// Options of an Intl formatter given to a function of the program:
//
//   function name(date: Date, options: Intl.DateTimeFormatOptions, utc: boolean): string {
//     const all = utc ? { ...options, timeZone: 'UTC' } : options;
//     return new Intl.DateTimeFormat('en-US', all).format(date);
//   }
//   name(date, { month: width }, true);
//
// Formats are resolved at conversion, from the options they can have. Where every call gives the
// function literal options (or values of a finite union), the sets of options are numbered: the
// parameter, and each constant made of it, holds the number of its set, a property read is a choice
// of that property's values, and the formatter is given one object literal chosen by the number.
// Only those sets are compiled, where a record type would name every combination of their values.
// The functions are called by name alone, and the options are only read, spread, passed on and given
// to a formatter, so nothing can tell the number from the object. Any other use leaves the program
// as it is, and the lowering reports it. A module constant of options stays what it is (its module's
// code may run at conversion): its set is written where it is used.
import ts from 'typescript';
import { evaluatedTextsOf } from './const-eval.mjs';
import { projectModules } from './class-rewrite.mjs';
import { rebuild } from './binding-rewrite.mjs';
import { initializedFirst, literalValue, OPTION_TYPES, optionsPosition, strip, wrapped } from './intl-options-inline.mjs';

const K = ts.SyntaxKind;
// (Each set is a format compiled for every locale the program can ask for.)
const MOST_SETS = 32;
const NONE = '{}';

const isOptionsType = type => {
  const parts = type && ts.isUnionTypeNode(type) ? type.types : type ? [type] : [];
  const named = parts.filter(part => part.kind !== K.UndefinedKeyword);
  return named.length === 1 && ts.isTypeReferenceNode(named[0]) && ts.isQualifiedName(named[0].typeName)
    && named[0].typeName.left.getText() === 'Intl' && OPTION_TYPES.has(named[0].typeName.right.text);
};
const isConst = declaration => ts.isVariableDeclaration(declaration) && ts.isVariableDeclarationList(declaration.parent)
  && Boolean(declaration.parent.flags & ts.NodeFlags.Const) && !ts.isForInStatement(declaration.parent.parent)
  && !ts.isForOfStatement(declaration.parent.parent);

export function rewriteIntlOptionSets(program, entry, host, errorsOf) {
  const checker = program.getTypeChecker();
  const files = [...projectModules(program, checker, program.getSourceFile(entry.fileName))];
  const edits = new Map();
  for (const edit of editsOf(files, checker, program.getSourceFile(entry.fileName))) {
    const file = edit.node.getSourceFile();
    if (!edits.has(file)) edits.set(file, []);
    edits.get(file).push({ start: edit.at ?? edit.node.getStart(file), end: edit.at ?? edit.node.end, text: edit.text });
  }
  if (!edits.size) return undefined;
  const evaluated = new Map(evaluatedTextsOf(program) ?? []);
  for (const file of edits.keys()) if (!evaluated.has(file.fileName)) evaluated.set(file.fileName, file.text);
  const next = rebuild(program, host, edits, evaluated);
  return errorsOf(next).length ? undefined : next;
}

function editsOf(files, checker, entry) {
  const visitAll = visit => files.forEach(visit);
  const resolved = symbol => symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  const symbolOf = node => resolved(ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
    ? checker.getShorthandAssignmentValueSymbol(node.parent)
    : ts.isExportSpecifier(node.parent) ? checker.getExportSpecifierLocalTargetSymbol(node.parent) : checker.getSymbolAtLocation(node));

  // The option variables (by symbol), and the functions with a parameter that is one.
  const variables = new Map();
  const functions = new Map();
  const add = (declaration, more = {}) => {
    const symbol = checker.getSymbolAtLocation(declaration.name);
    if (symbol && symbol.declarations.length === 1) variables.set(symbol, { declaration, uses: [], links: new Set(), sets: new Set(), ...more });
  };
  visitAll(function visit(node) {
    if (ts.isParameter(node) && isOptionsType(node.type) && ts.isIdentifier(node.name) && !node.dotDotDotToken && node.parent.body) {
      const fn = node.parent;
      const name = ts.isFunctionDeclaration(fn) ? fn.name
        : (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn) && !fn.name) && ts.isVariableDeclaration(wrapped(fn).parent)
          && isConst(wrapped(fn).parent) && !wrapped(fn).parent.type ? wrapped(fn).parent.name : undefined;
      const symbol = name && ts.isIdentifier(name) && checker.getSymbolAtLocation(name);
      if (symbol?.declarations.length === 1) {
        const position = fn.parameters.indexOf(node);
        add(node, { fn: symbol, position });
        if (!functions.has(symbol)) functions.set(symbol, []);
        functions.get(symbol).push(checker.getSymbolAtLocation(node.name));
      }
    }
    ts.forEachChild(node, visit);
  });
  if (!functions.size) return [];
  // Constants made of an option variable, in source order, and the constants of modules.
  const holds = node => {
    node = strip(node);
    if (ts.isIdentifier(node)) return variables.has(symbolOf(node));
    if (ts.isConditionalExpression(node)) return holds(node.whenTrue) || holds(node.whenFalse);
    return ts.isObjectLiteralExpression(node) && node.properties.some(property => ts.isSpreadAssignment(property) && holds(property.expression));
  };
  visitAll(function visit(node) {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && isConst(node) && node.initializer
        && (node.type ? isOptionsType(node.type) : holds(node.initializer))) add(node, { fixed: ts.isSourceFile(node.parent.parent.parent) });
    ts.forEachChild(node, visit);
  });

  const bad = new Set();
  const calls = new Map([...functions.keys()].map(symbol => [symbol, []]));
  const entrySymbol = checker.getSymbolAtLocation(entry);
  for (const symbol of entrySymbol ? checker.getExportsOfModule(entrySymbol) : []) {
    // (Anyone can call what the entry module exports.)
    for (const parameter of functions.get(resolved(symbol)) ?? []) bad.add(parameter);
    if (variables.has(resolved(symbol))) bad.add(resolved(symbol));
  }
  visitAll(function visit(node) {
    if (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) {
      // (`typeof name`: the type of a function or of options that are another type now.)
      (function named(inner) {
        if (ts.isIdentifier(inner)) {
          const symbol = symbolOf(inner);
          for (const parameter of functions.get(symbol) ?? []) bad.add(parameter);
          if (variables.has(symbol)) bad.add(symbol);
        }
        ts.forEachChild(inner, named);
      })(node);
      return;
    }
    if (ts.isIdentifier(node)) {
      const symbol = symbolOf(node);
      const variable = variables.get(symbol);
      if (variable && variable.declaration.name !== node) variable.uses.push(node);
      if (functions.has(symbol) && symbol.declarations[0].name !== node && !ts.isImportSpecifier(node.parent) && !ts.isExportSpecifier(node.parent)) {
        const callee = ts.isPropertyAccessExpression(node.parent) && node.parent.name === node ? node.parent : node;
        const call = wrapped(callee).parent;
        if (ts.isCallExpression(call) && call.expression === wrapped(callee) && !call.questionDotToken && !call.arguments.some(ts.isSpreadElement)) {
          calls.get(symbol).push(call);
        } else functions.get(symbol).forEach(parameter => bad.add(parameter));
      }
      if (node.text === 'arguments') {
        for (let at = node.parent; at; at = at.parent) {
          if (ts.isFunctionLike(at)) for (const parameter of at.parameters) bad.add(ts.isIdentifier(parameter.name) && checker.getSymbolAtLocation(parameter.name));
        }
      }
    }
    ts.forEachChild(node, visit);
  });

  // --- Sets ---------------------------------------------------------------------------------------

  // Every set of options, by its text: the properties in a fixed order, each its value's text.
  const catalog = new Map();
  const textOf = set => set.size ? `{ ${[...set].sort(([a], [b]) => a < b ? -1 : 1).map(([key, value]) => `${key}: ${value}`).join(', ')} }` : NONE;
  const intern = set => {
    const text = textOf(set);
    if (!catalog.has(text)) catalog.set(text, { number: catalog.size, set });
    return text;
  };
  class Unknown extends Error {}
  // The values of an option: `[{ test, value }]`, the last without a test, or undefined.
  // (A name is read alike before and after any other property of the object.)
  function valuesOf(node) {
    const plain = strip(node);
    if (ts.isStringLiteralLike(plain)) return [{ value: JSON.stringify(plain.text) }];
    if (literalValue(plain)) return [{ value: plain.getText() }];
    if (!ts.isIdentifier(plain)) return undefined;
    const type = checker.getTypeAtLocation(plain);
    const parts = type.isUnion() ? type.types : [type];
    const values = parts.map(part => part.flags & ts.TypeFlags.Undefined ? 'undefined' : part.isStringLiteral() ? JSON.stringify(part.value)
      : part.isNumberLiteral() && part.value >= 0 ? String(part.value) : part.flags & ts.TypeFlags.BooleanLiteral ? part.intrinsicName : undefined);
    if (values.includes(undefined)) return undefined;
    return values.map((value, at) => ({ value, ...at < values.length - 1 && { test: `${plain.text} === ${value}` } }));
  }
  // What an expression gives: a tree of `{ text }` (a set), `{ variable, change }` (an option variable's
  // set with other properties, `change(set)`), and `{ test, yes, no }`. Undefined where it is no options.
  function shapeOf(node) {
    node = strip(node);
    if (ts.isIdentifier(node)) {
      const symbol = symbolOf(node);
      if (variables.has(symbol)) return { variable: symbol, change: set => set, same: true };
      return node.text === 'undefined' ? { set: new Map(), absent: true } : undefined;
    }
    if (ts.isConditionalExpression(node)) {
      const yes = shapeOf(node.whenTrue);
      const no = shapeOf(node.whenFalse);
      return yes && no && { test: node.condition.getText(), condition: node.condition, yes, no };
    }
    if (!ts.isObjectLiteralExpression(node)) return undefined;
    // Each step sets a property or adds another variable's, whichever values the tests choose.
    let shape = { set: new Map() };
    const map = (tree, change) => tree.test !== undefined ? { ...tree, yes: map(tree.yes, change), no: map(tree.no, change) } : change(tree);
    for (const property of node.properties) {
      if (ts.isSpreadAssignment(property)) {
        // (Only what comes first: a later one would mix two variables.)
        if (property !== node.properties[0]) return undefined;
        shape = shapeOf(property.expression);
        if (!shape) return undefined;
        // (A copy of no options is an object without any.)
        shape = map(shape, leaf => leaf.set ? { set: leaf.set } : { variable: leaf.variable, change: leaf.change });
        continue;
      }
      const shorthand = ts.isShorthandPropertyAssignment(property);
      if (!shorthand && !ts.isPropertyAssignment(property) || !ts.isIdentifier(property.name) && !ts.isStringLiteral(property.name)) return undefined;
      const key = property.name.text;
      const values = valuesOf(shorthand ? property.name : property.initializer);
      if (!values) return undefined;
      const put = value => set => {
        const next = new Map(set);
        if (value === 'undefined') next.delete(key);
        else next.set(key, value);
        return next;
      };
      shape = map(shape, leaf => values.reduceRight((rest, { test, value }) => {
        const one = leaf.set ? { set: put(value)(leaf.set) } : { variable: leaf.variable, change: set => put(value)(leaf.change(set)) };
        return test === undefined ? one : { test, yes: one, no: rest };
      }, undefined));
    }
    return shape;
  }
  const leaves = shape => shape.test !== undefined ? [...leaves(shape.yes), ...leaves(shape.no)] : [shape];
  // The sets a shape can give, from those its variables are known to have.
  const setsOf = shape => leaves(shape).flatMap(leaf => leaf.set ? [intern(leaf.set)]
    : [...variables.get(leaf.variable).sets].map(text => intern(leaf.change(catalog.get(text).set))));

  // --- Uses ---------------------------------------------------------------------------------------

  // Where options go: `target` is the variable given them.
  const flows = [];
  const flow = (target, node) => {
    const shape = shapeOf(node);
    if (!shape) {
      bad.add(target);
      return;
    }
    flows.push({ target, node, shape });
    for (const leaf of leaves(shape)) {
      if (!leaf.variable) continue;
      variables.get(target).links.add(leaf.variable);
      variables.get(leaf.variable).links.add(target);
    }
  };
  for (const [symbol, { declaration, fn, position }] of variables) {
    if (!fn) {
      flow(symbol, declaration.initializer);
      continue;
    }
    if (declaration.initializer) flow(symbol, declaration.initializer);
    for (const call of calls.get(fn)) {
      const argument = call.arguments[position];
      if (argument && !(declaration.initializer && ts.isIdentifier(strip(argument)) && strip(argument).text === 'undefined')) flow(symbol, argument);
      else if (!declaration.initializer) flows.push({ target: symbol, shape: { set: new Map() } });
    }
  }
  const given = new Set(flows.map(item => item.node).filter(Boolean));
  const formatters = new Map();
  const reads = [];
  for (const [symbol, variable] of variables) {
    for (const use of variable.uses) {
      let at = wrapped(use);
      const { parent } = at;
      if (ts.isPropertyAccessExpression(parent) && parent.expression === at && !ts.isCallExpression(wrapped(parent).parent)
          && !isWritten(parent)) {
        reads.push({ symbol, node: parent });
        continue;
      }
      // Up to the whole expression it is options of.
      for (;;) {
        if (given.has(at) || optionsPosition(at, checker)) break;
        const outer = at.parent;
        if (ts.isConditionalExpression(outer) && outer.condition !== at) at = wrapped(outer);
        else if (ts.isSpreadAssignment(outer) && outer.parent.properties[0] === outer) at = wrapped(outer.parent);
        else {
          at = undefined;
          break;
        }
      }
      if (!at) bad.add(symbol);
      else if (!given.has(at)) {
        const shape = shapeOf(at);
        if (shape) formatters.set(at, shape);
        else bad.add(symbol);
      }
    }
  }
  // A parameter with a default takes it for `undefined`, which has no number of its own.
  const absent = (symbol, seen = new Set()) => {
    const { declaration, fn } = variables.get(symbol);
    if (seen.has(symbol)) return false;
    seen.add(symbol);
    if (fn) return !declaration.initializer && (Boolean(declaration.questionToken) || ts.isUnionTypeNode(declaration.type));
    return flows.some(({ target, shape }) => target === symbol && leaves(shape).some(leaf => leaf.absent || leaf.same && absent(leaf.variable, seen)));
  };
  for (const { target, node, shape } of flows) {
    const { declaration, fn } = variables.get(target);
    if (fn && declaration.initializer && node !== declaration.initializer
        && leaves(shape).some(leaf => leaf.absent || leaf.same && absent(leaf.variable))) bad.add(target);
  }
  // A module constant is literal options, written where code runs that its declaration has run before.
  for (const [symbol, { declaration, fixed, uses }] of variables) {
    if (!fixed) continue;
    const shape = shapeOf(declaration.initializer);
    if (!shape?.set && !leaves(shape ?? {}).every(leaf => leaf.variable && variables.get(leaf.variable).fixed)
        || uses.some(use => use.getSourceFile() !== declaration.getSourceFile()) || !initializedFirst(declaration, uses, checker)) bad.add(symbol);
  }
  // A test copied with an edit in it, or that reads options, is left alone.
  const readsOptions = node => ts.isIdentifier(node) && (variables.has(symbolOf(node)) || functions.has(symbolOf(node))) || Boolean(ts.forEachChild(node, readsOptions));
  const conditions = shape => shape.test === undefined ? [] : [shape.condition, ...conditions(shape.yes), ...conditions(shape.no)].filter(Boolean);
  const unusable = shape => conditions(shape).some(readsOptions);
  for (const { target, shape } of flows) if (unusable(shape)) bad.add(target);
  for (const shape of formatters.values()) if (unusable(shape)) leaves(shape).forEach(leaf => leaf.variable && bad.add(leaf.variable));
  // The parameters of one function stand or fall with the variables they are given.
  for (const pending = [...bad]; pending.length;) {
    for (const linked of variables.get(pending.pop())?.links ?? []) {
      if (bad.has(linked)) continue;
      bad.add(linked);
      pending.push(linked);
    }
  }
  const kept = symbol => !bad.has(symbol);
  if (![...variables.keys()].some(symbol => kept(symbol) && variables.get(symbol).fn)) return [];
  for (let changed = true; changed;) {
    changed = false;
    for (const { target, shape } of flows) {
      if (!kept(target)) continue;
      const { sets } = variables.get(target);
      for (const text of setsOf(shape)) {
        if (sets.has(text)) continue;
        sets.add(text);
        changed = true;
      }
      if (sets.size > MOST_SETS) return [];
    }
  }

  // --- Edits --------------------------------------------------------------------------------------

  const number = text => String(catalog.get(text).number);
  // A choice by the number `name` holds, over `[set, text]`: equal texts share a test.
  const choice = (name, list) => {
    const groups = new Map();
    for (const [set, text] of list) groups.set(text, [...groups.get(text) ?? [], `${name} === ${number(set)}`]);
    const texts = [...groups];
    return texts.reduceRight((rest, [text, tests]) => rest === undefined ? text : `${tests.join(' || ')} ? ${text} : ${rest}`, undefined);
  };
  const nameOf = symbol => variables.get(symbol).declaration.name.text;
  const write = (shape, leafText) => shape.test !== undefined
    ? `(${shape.test}) ? ${write(shape.yes, leafText)} : ${write(shape.no, leafText)}` : `(${leafText(shape)})`;
  // (A module constant has one set.)
  const only = leaf => leaf.set ?? (variables.get(leaf.variable).fixed
    ? leaf.change(catalog.get([...variables.get(leaf.variable).sets][0]).set) : undefined);
  const numbered = leaf => only(leaf) ? number(intern(only(leaf))) : leaf.same ? nameOf(leaf.variable)
    : choice(nameOf(leaf.variable), [...variables.get(leaf.variable).sets].map(text => [text, number(intern(leaf.change(catalog.get(text).set)))])) ?? '0';
  const chosen = leaf => only(leaf) ? textOf(only(leaf))
    : choice(nameOf(leaf.variable), [...variables.get(leaf.variable).sets].map(text => [text, textOf(leaf.change(catalog.get(text).set))])) ?? NONE;

  const edits = [];
  for (const [symbol, { declaration, fn, fixed, sets }] of variables) {
    if (!kept(symbol) || fixed) continue;
    if (declaration.type) edits.push({ node: declaration.type, text: 'number' });
    else edits.push({ node: declaration, at: declaration.name.end, text: ': number' });
    // (A parameter that may be left out holds the number of no options.)
    if (fn && declaration.questionToken) {
      edits.push({ node: declaration.questionToken, text: '' });
      edits.push({ node: declaration, at: declaration.end, text: ' = ' + number(intern(new Map())) });
      sets.add(intern(new Map()));
    }
  }
  for (const { target, node, shape } of flows) if (node && kept(target) && !variables.get(target).fixed) edits.push({ node, text: write(shape, numbered) });
  for (const [node, shape] of formatters) {
    if (leaves(shape).every(leaf => !leaf.variable || kept(leaf.variable))) edits.push({ node, text: write(shape, chosen) });
  }
  for (const { symbol, node } of reads) {
    if (!kept(symbol)) continue;
    const list = [...variables.get(symbol).sets].map(text => [text, catalog.get(text).set.get(node.name.text) ?? 'undefined']);
    const type = [...new Set([...list.map(([, text]) => text), 'undefined'])].join(' | ');
    edits.push({ node, text: list.length ? `(${choice(nameOf(symbol), list)} as ${type})` : 'undefined' });
  }
  return edits;
}

// Whether a property is assigned, updated or deleted there.
function isWritten(access) {
  const at = wrapped(access);
  const { parent } = at;
  return ts.isBinaryExpression(parent) && parent.left === at && parent.operatorToken.kind >= K.FirstAssignment && parent.operatorToken.kind <= K.LastAssignment
    || (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent)) && [K.PlusPlusToken, K.MinusMinusToken].includes(parent.operator)
    || ts.isDeleteExpression(parent) || ts.isArrayLiteralExpression(parent) || ts.isForInStatement(parent) || ts.isForOfStatement(parent) && parent.initializer === at
    || ts.isPropertyAssignment(parent) && parent.initializer === at && ts.isObjectLiteralExpression(parent.parent)
      && ts.isBinaryExpression(wrapped(parent.parent).parent) && wrapped(parent.parent).parent.left === wrapped(parent.parent);
}
