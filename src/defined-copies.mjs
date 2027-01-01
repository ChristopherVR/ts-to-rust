// Calls of a function that copies an object without the properties that are `undefined`, passed
// an object literal:
//
//   function defined<T extends object>(source: T): { [K in keyof T]?: Exclude<T[K], undefined> } {
//     const result: Record<string, unknown> = {};
//     for (const key in source) if (source[key] !== undefined) result[key] = source[key];
//     return result as ...;
//   }
//   defined({ size, name: a?.name })
//
// Such a function works on objects of every type, so compiled as written it holds each value as a
// dynamic one, and a value that is shared with the rest of the program cannot become one. The
// literal says which properties there are, so the call is written as one of a function for them:
//
//   function defined0<A, B>(source: { size?: A | undefined; name?: B | undefined }): { size?: A; name?: B } {
//     return { ...(source.size !== undefined && { size: source.size }), ... };
//   }
//
// A function that copies them over another object (`mergeDefined(styles, own)`, or `mergeDefined`
// given as a callback) is written for the type it is used with:
//
//   const next = { ...resolved } as Record<string, unknown>;
//   for (const [key, value] of Object.entries(own)) if (value !== undefined) next[key] = value;
//   return next as R;
//
//   function mergeDefinedOfStyle(resolved: Style, own: Style): Style {
//     const next: Style = { ...resolved, ...own };
//     if (own.bold === undefined) { if (resolved.bold !== undefined) next.bold = resolved.bold; else if (!('bold' in resolved)) delete next.bold; }
//     ...
//     return next;
//   }
//
// One property copied under a name known only when the program runs, where it is not `undefined`, is a
// function that names each property:
//
//   const value = (own as Record<string, unknown>)[key];
//   if (value !== undefined) (result as Record<string, unknown>)[key] = value;
//
//   copyPropertyOfStyle(result, own, key);
//   function copyPropertyOfStyle(to: Style, from: Style, key: string): void {
//     switch (key) { case 'bold': if (from.bold !== undefined) to.bold = from.bold; break; ... }
//   }
//
// The function is known by its statements (`copiesDefined`), not by its name. Calls the edited
// program does not check with stay as written.
import ts from 'typescript';
import { evaluatedTextsOf } from './const-eval.mjs';
import { projectModules } from './class-rewrite.mjs';
import { rebuild } from './binding-rewrite.mjs';
import { applyEdits } from './source-edits.mjs';
import { mapPosition } from './js-emit.mjs';

const K = ts.SyntaxKind;

export function rewriteDefinedCopies(program, entry, host, errorsOf) {
  const checker = program.getTypeChecker();
  const files = [...projectModules(program, checker, program.getSourceFile(entry.fileName))];
  const known = new Map();
  const calls = new Map();
  for (const file of files) {
    const found = callsOf(file, checker, known);
    if (found.length) calls.set(file, found);
  }
  while (calls.size) {
    const edits = new Map([...calls].map(([file, list]) => [file, editsOf(file, list)]));
    const evaluated = new Map(evaluatedTextsOf(program) ?? []);
    for (const file of edits.keys()) if (!evaluated.has(file.fileName)) evaluated.set(file.fileName, file.text);
    const next = rebuild(program, host, edits, evaluated);
    const errors = errorsOf(next);
    if (!errors.length) return next;
    let dropped = false;
    for (const [file, list] of calls) {
      const places = errors.filter(error => error.file && error.file.fileName === next.getSourceFile(file.fileName)?.fileName)
        .map(error => mapPosition(applyEdits(file.text, edits.get(file)), error.start));
      const kept = list.filter(call => !places.some(at => at >= call.statement.getStart(file) && at <= call.statement.end));
      if (kept.length === list.length) continue;
      dropped = true;
      if (kept.length) calls.set(file, kept);
      else calls.delete(file);
    }
    if (!dropped) return undefined;
  }
  return undefined;
}

function callsOf(file, checker, known) {
  const found = [];
  (function visit(node) {
    ts.forEachChild(node, visit);
    const overlay = ts.isIdentifier(node) && overlayOf(node, checker, known);
    if (overlay) found.push(overlay);
    const step = stepOf(node, checker);
    if (step) found.push(step);
    if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression) || node.questionDotToken || node.typeArguments
        || node.arguments.length !== 1) return;
    const literal = bare(node.arguments[0]);
    const names = ts.isObjectLiteralExpression(literal) && namesOf(literal);
    if (!names || !names.length) return;
    let symbol = checker.getSymbolAtLocation(node.expression);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    if (!symbol) return;
    if (!known.has(symbol)) known.set(symbol, copiesDefined(symbol, checker));
    if (!known.get(symbol) || known.get(symbol).over !== undefined) return;
    found.push({ node, names, statement: statementOf(node) });
  })(file);
  return found;
}

function statementOf(node) {
  while (node.parent && !ts.isStatement(node)) node = node.parent;
  return node;
}

// `own[key]` of a plain object under a name held by a constant: `{ object, key }`.
function keyedRead(node, checker) {
  node = bare(node);
  if (!ts.isElementAccessExpression(node) || node.questionDotToken || !ts.isIdentifier(node.argumentExpression)) return undefined;
  const object = bare(node.expression);
  for (let at = object; ; at = at.expression) {
    if (ts.isIdentifier(at)) break;
    if (!ts.isPropertyAccessExpression(at) || at.questionDotToken) return undefined;
  }
  const key = checker.getSymbolAtLocation(node.argumentExpression);
  const list = key?.valueDeclaration;
  let holder = list;
  while (holder && (ts.isBindingElement(holder) || ts.isBindingPattern(holder))) holder = holder.parent;
  const constant = holder && (ts.isVariableDeclaration(holder) && ts.getCombinedNodeFlags(holder) & ts.NodeFlags.Const);
  return constant ? { object, key, name: node.argumentExpression } : undefined;
}

// A statement (or two) that copies one property where it is not `undefined`, or a loop that does so
// for each of an object's: `{ statement, step }`.
function stepOf(node, checker) {
  const isUndefined = part => ts.isIdentifier(part) && part.text === 'undefined';
  const symbolAt = part => ts.isIdentifier(part) ? checker.getSymbolAtLocation(part) : undefined;
  if (!ts.isIfStatement(node) || node.elseStatement) return undefined;
  const test = bare(node.expression);
  if (!ts.isBinaryExpression(test) || test.operatorToken.kind !== K.ExclamationEqualsEqualsToken || !isUndefined(bare(test.right))) return undefined;
  const [write, ...more] = statementsOf(node.thenStatement);
  if (!write || more.length || !ts.isExpressionStatement(write) || !ts.isBinaryExpression(write.expression)
      || write.expression.operatorToken.kind !== K.EqualsToken) return undefined;
  const to = keyedRead(write.expression.left, checker);
  if (!to) return undefined;
  const tested = bare(test.left), written = bare(write.expression.right);
  const same = (one, other) => one && other && one.key === other.key && one.object.getText() === other.object.getText();
  const made = (from, start, loop) => {
    const step = copiedProperties(from, to, checker, node);
    return step && { node, step: { ...step, start, loop, text: `(${to.object.getText()}, ${from.object.getText()}, ${to.name.text})` },
      statement: { getStart: () => start, end: node.end } };
  };
  const file = node.getSourceFile();
  if (ts.isElementAccessExpression(tested)) {
    const from = keyedRead(tested, checker);
    return same(from, keyedRead(written, checker)) && from.key === to.key ? made(from, node.getStart(file)) : undefined;
  }
  const value = symbolAt(tested);
  const held = value?.valueDeclaration;
  if (!held || symbolAt(written) !== value) return undefined;
  let uses = 0;
  (function visit(part) {
    if (ts.isIdentifier(part) && part.text === value.name && part !== held.name && checker.getSymbolAtLocation(part) === value) uses++;
    ts.forEachChild(part, visit);
  })(ts.isVariableDeclaration(held) ? held.parent.parent.parent : node);
  if (uses !== 2) return undefined;
  if (ts.isVariableDeclaration(held) && held.initializer && held.parent.declarations.length === 1 && ts.getCombinedNodeFlags(held) & ts.NodeFlags.Const) {
    // `const value = own[key]; if (value !== undefined) result[key] = value;`
    const list = node.parent.statements;
    if (!list || list[list.indexOf(node) - 1] !== held.parent.parent) return undefined;
    const from = keyedRead(held.initializer, checker);
    return from?.key === to.key ? made(from, held.parent.parent.getStart(file)) : undefined;
  }
  // `for (const [key, value] of Object.entries(own)) if (value !== undefined) result[key] = value;`
  const loop = ts.isBlock(node.parent) && node.parent.statements.length === 1 ? node.parent.parent : node.parent;
  if (!ts.isForOfStatement(loop) || loop.awaitModifier || !ts.isBindingElement(held) || held.initializer || held.dotDotDotToken
      || held.parent.parent !== loop.initializer.declarations?.[0] || held.parent.elements.length !== 2 || held.parent.elements[1] !== held
      || to.key.valueDeclaration !== held.parent.elements[0]) return undefined;
  const entries = bare(loop.expression);
  if (!ts.isCallExpression(entries) || entries.arguments.length !== 1 || entries.expression.getText() !== 'Object.entries') return undefined;
  const object = bare(entries.arguments[0]);
  return ts.isIdentifier(object) ? made({ object, key: to.key }, loop.getStart(file), loop) : undefined;
}

// The properties a step can copy from one object to the other, or undefined where it could write one
// that the other's type does not have.
function copiedProperties(from, to, checker, node) {
  const plain = part => {
    const type = checker.getNonNullableType(checker.getTypeAtLocation(part));
    return type.flags & ts.TypeFlags.Object && !(type.symbol?.flags & ts.SymbolFlags.Class) && !checker.isArrayLikeType(type)
      && !type.getCallSignatures().length && !checker.getIndexInfosOfType(type).length ? type : undefined;
  };
  const [source, target] = [plain(from.object), plain(to.object)];
  if (!source || !target) return undefined;
  const key = checker.getTypeOfSymbolAtLocation(to.key, node);
  const literals = key.isUnion() && key.types.every(part => part.isStringLiteral()) ? key.types.map(part => part.value)
    : key.isStringLiteral() ? [key.value] : undefined;
  const names = literals ?? checker.getPropertiesOfType(source).map(property => property.name);
  if (!names.length || names.some(name => name.startsWith('__')
      || [source, target].some(type => !checker.getPropertyOfType(type, name) || checker.getPropertyOfType(type, name).flags & (ts.SymbolFlags.Method | ts.SymbolFlags.Accessor)))) return undefined;
  const text = type => checker.typeToString(type, node, ts.TypeFormatFlags.NoTruncation);
  return { names, from: text(source), to: text(target), symbol: target.aliasSymbol ?? target.symbol };
}

// A use of a function that copies the defined properties of one object over another: a call, or the
// function given where a callback of known types is expected. `{ node, type, properties, over }`.
function overlayOf(node, checker, known) {
  const { parent } = node;
  const called = ts.isCallExpression(parent) && parent.expression === node;
  if (called ? parent.questionDotToken || parent.arguments.length !== 2 || parent.arguments.some(ts.isSpreadElement)
    : !(ts.isCallExpression(parent) && parent.arguments.includes(node))) return undefined;
  let symbol = checker.getSymbolAtLocation(node);
  if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
  if (!symbol || !(symbol.flags & (ts.SymbolFlags.Function | ts.SymbolFlags.Variable))) return undefined;
  if (!known.has(symbol)) known.set(symbol, copiesDefined(symbol, checker));
  const copies = known.get(symbol);
  if (!copies || copies.over === undefined) return undefined;
  const wanted = called ? checker.getResolvedSignature(parent) : checker.getTypeAtLocation(node).getCallSignatures()[0];
  const contextual = called ? undefined : checker.getResolvedSignature(parent)?.parameters[parent.arguments.indexOf(node)];
  const given = contextual ? checker.getTypeOfSymbolAtLocation(contextual, parent).getCallSignatures()[0] : wanted;
  const type = given && checker.getNonNullableType(given.getReturnType());
  if (!type || !(type.flags & ts.TypeFlags.Object) || type.symbol?.flags & ts.SymbolFlags.Class || checker.isArrayType(type) || checker.isTupleType(type)
      || type.getCallSignatures().length || checker.getIndexInfosOfType(type).length) return undefined;
  const properties = checker.getPropertiesOfType(type);
  if (!properties.length || properties.some(property => property.name.startsWith('__') || String(Number(property.name)) === property.name
      || property.flags & (ts.SymbolFlags.Method | ts.SymbolFlags.Accessor))) return undefined;
  const text = checker.typeToString(type, node, ts.TypeFormatFlags.NoTruncation);
  return { node, overlay: { type: text, over: copies.over, called: symbol.name, symbol: type.aliasSymbol ?? type.symbol,
    properties: properties.map(property => ({ name: property.name, optional: Boolean(property.flags & ts.SymbolFlags.Optional),
      present: !(property.flags & ts.SymbolFlags.Optional) && !mayBeUndefined(checker.getTypeOfSymbol(property)) })) },
    end: called && parent.typeArguments ? node.parent.typeArguments.end + 1 : node.end, statement: statementOf(node) };
}
const mayBeUndefined = type => (type.isUnion() ? type.types : [type]).some(part => part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Any | ts.TypeFlags.Unknown));

// The names of a literal's properties, or undefined where it has others than plain ones, or names
// that are not listed in the order they are written in.
function namesOf(literal) {
  const names = [];
  for (const property of literal.properties) {
    if (!(ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property))
        || !(ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))) return undefined;
    const name = property.name.text;
    if (name === '__proto__' || String(Number(name)) === name || names.includes(name)) return undefined;
    names.push(name);
  }
  return names;
}

function editsOf(file, calls) {
  const edits = [], helpers = new Map();
  let count = 0;
  const fresh = () => {
    let name;
    do name = `__tsr_defined${count++}`; while (file.identifiers?.has(name));
    return name;
  };
  const overlays = new Map();
  for (const { node, overlay, end } of calls) {
    if (!overlay) continue;
    const key = JSON.stringify([overlay.called, overlay.type, overlay.over]);
    if (!overlays.has(key)) {
      const named = overlay.symbol && /^[A-Za-z]\w*$/u.test(overlay.symbol.name) ? `${overlay.called}Of${overlay.symbol.name}` : undefined;
      const taken = name => file.identifiers?.has(name) || [...overlays.values()].some(other => other.name === name);
      overlays.set(key, { ...overlay, name: named && !taken(named) ? named : fresh() });
    }
    edits.push({ start: node.getStart(file), end, text: overlays.get(key).name });
  }
  const steps = new Map();
  for (const { node, step } of calls) {
    if (!step) continue;
    const key = JSON.stringify([step.from, step.to, step.names]);
    if (!steps.has(key)) {
      const named = step.symbol && /^[A-Za-z]\w*$/u.test(step.symbol.name) ? `copyPropertyOf${step.symbol.name}` : undefined;
      const taken = name => file.identifiers?.has(name) || [...steps.values()].some(other => other.name === name);
      steps.set(key, { ...step, name: named && !taken(named) ? named : fresh() });
    }
    const call = `${steps.get(key).name}${step.text};`;
    const { loop } = step;
    edits.push({ start: step.start, end: node.end, text: loop
      ? `for (const ${loop.initializer.declarations[0].name.elements[0].name.text} of Object.keys(${bare(bare(loop.expression).arguments[0]).getText()})) ${call}` : call });
    if (loop && loop.end !== node.end) edits.at(-1).end = loop.end;
  }
  for (const { node, names } of calls) {
    if (!names) continue;
    const key = JSON.stringify(names);
    if (!helpers.has(key)) helpers.set(key, { name: fresh(), names });
    edits.push({ start: node.expression.getStart(file), end: node.expression.end, text: helpers.get(key).name });
  }
  const text = [...helpers.values()].map(({ name, names }) => {
    const quoted = names.map(name => /^[A-Za-z_$][\w$]*$/u.test(name) ? name : JSON.stringify(name));
    const read = index => quoted[index] === names[index] ? `source.${names[index]}` : `source[${quoted[index]}]`;
    return `\nfunction ${name}<${names.map((_, index) => `T${index} = never`).join(', ')}>(source: { ${
      quoted.map((name, index) => `${name}?: T${index} | undefined`).join('; ')} }): { ${
      quoted.map((name, index) => `${name}?: T${index}`).join('; ')} } { return { ${
      quoted.map((name, index) => `...(${read(index)} !== undefined && { ${name}: ${read(index)} })`).join(', ')} }; }`;
  });
  for (const { name, type, properties, over } of overlays.values()) {
    const [base, own] = over ? ['own', 'resolved'] : ['resolved', 'own'];
    // (The properties of `own` come in the order it has them, which a spread of each could not give.)
    const kept = properties.filter(property => !property.present).map(property => {
      const plain = /^[A-Za-z_$][\w$]*$/u.test(property.name);
      const key = JSON.stringify(property.name);
      const at = object => plain ? `${object}.${property.name}` : `${object}[${key}]`;
      return ` if (${at('own')} === undefined) { if (${at('resolved')} !== undefined) ${at('next')} = ${at('resolved')};${
        property.optional ? ` else if (!(${key} in resolved)) delete ${at('next')};` : ''} }`;
    });
    text.push(`\nfunction ${name}(${base}: ${type}, ${own}: ${type}): ${type} { const next: ${type} = { ...resolved, ...own };${kept.join('')} return next; }`);
  }
  for (const { name, from, to, names } of steps.values()) {
    const cases = names.map(property => {
      const at = object => /^[A-Za-z_$][\w$]*$/u.test(property) ? `${object}.${property}` : `${object}[${JSON.stringify(property)}]`;
      return ` case ${JSON.stringify(property)}: if (${at('from')} !== undefined) ${at('to')} = ${at('from')}; break;`;
    });
    text.push(`\nfunction ${name}(to: ${to}, from: ${from}, key: string): void { switch (key) {${cases.join('')} } }`);
  }
  edits.push({ start: file.text.length, end: file.text.length, text: text.join('') + '\n' });
  return edits;
}

const bare = node => {
  while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)
    || ts.isNonNullExpression(node) || ts.isSatisfiesExpression(node)) node = node.expression;
  return node;
};
const statementsOf = node => ts.isBlock(node) ? [...node.statements] : [node];

// Whether the function `symbol` gives a new object with its argument's own properties that are not
// `undefined`, in their order, and does nothing else. With a second parameter the new object starts as
// a copy of one of the two, and gets the properties of the other: `{ over }`, the index of the copied one.
function copiesDefined(symbol, checker) {
  const bodies = symbol.declarations?.filter(node => ts.isFunctionDeclaration(node) && node.body) ?? [];
  const variable = symbol.declarations?.length === 1 && ts.isVariableDeclaration(symbol.declarations[0])
    && ts.getCombinedNodeFlags(symbol.declarations[0]) & ts.NodeFlags.Const && symbol.declarations[0].initializer;
  const fn = bodies.length === 1 && symbol.declarations.every(ts.isFunctionDeclaration) ? bodies[0]
    : variable && (ts.isArrowFunction(variable) || ts.isFunctionExpression(variable)) ? variable : undefined;
  if (!fn || fn.asteriskToken || fn.modifiers?.some(modifier => modifier.kind === K.AsyncKeyword) || ![1, 2].includes(fn.parameters.length)) return false;
  if (fn.parameters.some(({ name, initializer, dotDotDotToken }) => !ts.isIdentifier(name) || initializer || dotDotDotToken)) return false;
  const symbolAt = node => ts.isIdentifier(node) ? checker.getSymbolAtLocation(node) : undefined;
  const parameters = fn.parameters.map(parameter => symbolAt(parameter.name));
  const sources = new Set(parameters.length === 1 ? parameters : []);
  let over;
  const isSource = node => sources.has(symbolAt(bare(node)));
  const isUndefined = node => ts.isIdentifier(node) && node.text === 'undefined' || ts.isVoidExpression(node) && ts.isNumericLiteral(node.expression);
  const global = (node, name) => ts.isIdentifier(node) && node.text === name
    && (symbolAt(node)?.declarations ?? []).every(declaration => declaration.getSourceFile().isDeclarationFile);
  // `Object.<name>(source)`
  const listed = (node, name) => ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === name
    && global(node.expression.expression, 'Object') && node.arguments.length === 1 && isSource(node.arguments[0]);
  // `value !== undefined`, or with `equal` `value === undefined`
  const tests = (node, isValue, equal = false) => {
    node = bare(node);
    if (!ts.isBinaryExpression(node) || node.operatorToken.kind !== (equal ? K.EqualsEqualsEqualsToken : K.ExclamationEqualsEqualsToken)) return false;
    return isValue(bare(node.left)) && isUndefined(bare(node.right)) || isUndefined(bare(node.left)) && isValue(bare(node.right));
  };

  const statements = ts.isBlock(fn.body) ? [...fn.body.statements] : [];
  const last = ts.isBlock(fn.body) ? statements.pop() : undefined;
  const given = ts.isBlock(fn.body) ? last && ts.isReturnStatement(last) && last.expression && bare(last.expression) : bare(fn.body);
  if (!given) return false;
  let result;
  while (statements.length && ts.isVariableStatement(statements[0])) {
    const list = statements.shift().declarationList;
    if (!(list.flags & ts.NodeFlags.Const)) return false;
    for (const declaration of list.declarations) {
      if (!ts.isIdentifier(declaration.name) || !declaration.initializer) return false;
      const value = bare(declaration.initializer);
      const [copied, ...others] = !result && parameters.length === 2 && ts.isObjectLiteralExpression(value) ? value.properties : [];
      if (copied && !others.length && ts.isSpreadAssignment(copied) && parameters.includes(symbolAt(bare(copied.expression)))) {
        over = parameters.indexOf(symbolAt(bare(copied.expression)));
        sources.add(parameters[1 - over]);
        result = symbolAt(declaration.name);
      } else if (isSource(value)) sources.add(symbolAt(declaration.name));
      else if (parameters.length === 1 && !result && ts.isObjectLiteralExpression(value) && !value.properties.length) result = symbolAt(declaration.name);
      else return false;
    }
  }
  // `Object.fromEntries(Object.entries(source).filter(([, value]) => value !== undefined))`
  if (!result) {
    if (statements.length || !ts.isCallExpression(given) || !ts.isPropertyAccessExpression(given.expression) || given.expression.name.text !== 'fromEntries'
        || !global(given.expression.expression, 'Object') || given.arguments.length !== 1) return false;
    const filter = bare(given.arguments[0]);
    if (!ts.isCallExpression(filter) || !ts.isPropertyAccessExpression(filter.expression) || filter.expression.name.text !== 'filter'
        || filter.arguments.length !== 1 || !listed(bare(filter.expression.expression), 'entries')) return false;
    const test = bare(filter.arguments[0]);
    if (!ts.isArrowFunction(test) || test.modifiers || test.parameters.length !== 1 || ts.isBlock(test.body)) return false;
    const { name } = test.parameters[0];
    const value = ts.isArrayBindingPattern(name) && name.elements.length === 2 && ts.isBindingElement(name.elements[1])
      && !name.elements[1].initializer && !name.elements[1].dotDotDotToken && symbolAt(name.elements[1].name);
    return Boolean(value) && tests(test.body, node => symbolAt(node) === value) && {};
  }
  if (symbolAt(given) !== result || statements.length !== 1) return false;
  const [loop] = statements;
  if (!(ts.isForInStatement(loop) || ts.isForOfStatement(loop) && !loop.awaitModifier) || !ts.isVariableDeclarationList(loop.initializer)
      || !(loop.initializer.flags & ts.NodeFlags.Const)) return false;
  const { name } = loop.initializer.declarations[0];
  const listing = bare(loop.expression);
  let key;
  const values = new Set();
  if (ts.isIdentifier(name)) {
    if (!(ts.isForInStatement(loop) ? isSource(listing) : listed(listing, 'keys'))) return false;
    key = symbolAt(name);
  } else {
    if (!ts.isForOfStatement(loop) || !listed(listing, 'entries') || !ts.isArrayBindingPattern(name) || name.elements.length !== 2
        || name.elements.some(element => !ts.isBindingElement(element) || element.initializer || element.dotDotDotToken || !ts.isIdentifier(element.name))) return false;
    key = symbolAt(name.elements[0].name);
    values.add(symbolAt(name.elements[1].name));
  }
  const isKey = node => symbolAt(bare(node)) === key;
  const isValue = node => {
    node = bare(node);
    return values.has(symbolAt(node)) || ts.isElementAccessExpression(node) && !node.questionDotToken && isSource(node.expression) && isKey(node.argumentExpression);
  };
  // `Object.hasOwn(source, key)`, `Object.prototype.hasOwnProperty.call(source, key)`, `source.hasOwnProperty(key)`
  const owns = node => {
    node = bare(node);
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return false;
    const { expression: callee, arguments: args } = node;
    const text = callee.getText().replace(/\s/gu, '');
    if (args.length === 2) return (text === 'Object.hasOwn' || text === 'Object.prototype.hasOwnProperty.call') && isSource(args[0]) && isKey(args[1]);
    return false;
  };
  const writes = list => {
    if (list.length !== 1 || !ts.isExpressionStatement(list[0]) || !ts.isBinaryExpression(list[0].expression)) return false;
    const { left, operatorToken, right } = list[0].expression;
    return operatorToken.kind === K.EqualsToken && ts.isElementAccessExpression(left) && symbolAt(bare(left.expression)) === result
      && isKey(left.argumentExpression) && isValue(right);
  };
  // The statements left once a property is known to be there.
  const body = (list, tested) => {
    const [first, ...rest] = list;
    if (!first) return false;
    if (ts.isVariableStatement(first)) {
      const [declaration, more] = first.declarationList.declarations;
      if (more || !(first.declarationList.flags & ts.NodeFlags.Const) || !declaration.initializer || !isValue(declaration.initializer)
          || !ts.isIdentifier(declaration.name)) return false;
      values.add(symbolAt(declaration.name));
      return body(rest, tested);
    }
    if (ts.isIfStatement(first) && !first.elseStatement) {
      const inner = statementsOf(first.thenStatement);
      if (tests(first.expression, isValue, true) && inner.length === 1 && ts.isContinueStatement(inner[0]) && !inner[0].label) return body(rest, true);
      if (rest.length) return false;
      if (owns(first.expression)) return body(inner, tested);
      const test = bare(first.expression);
      if (ts.isBinaryExpression(test) && test.operatorToken.kind === K.AmpersandAmpersandToken) {
        return owns(test.left) && tests(test.right, isValue) && body(inner, true);
      }
      return tests(test, isValue) && body(inner, true);
    }
    return tested && writes(list);
  };
  return body(statementsOf(loop.statement), false) && { over };
}
