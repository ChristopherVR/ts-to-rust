// Compound assignments, increments and logical assignments of one entry of a string-keyed
// dictionary (`d[k] += n`, `d.k++`, `d[k] ??= v`) wherever the dictionary is held (a local, a
// field, module state or a shared handle), and of one element of an array held in a class field
// (`this.counts[i]!++`). As in JavaScript, the key runs once, the entry is read, then the value
// runs (only when a logical assignment assigns), and the entry is written. A missing entry
// reads as `undefined`: NaN in arithmetic and the text "undefined" in `+=` of a string. (Local
// and shared arrays, and entries of symbol keys, are handled where they are lowered.)
import ts from 'typescript';

const K = ts.SyntaxKind;
const UNITS = text => ({ kind: 'textliteral', units: Array.from({ length: text.length }, (_, i) => text.charCodeAt(i)) });

export function createKeyedUpdates(ctx) {
  const { checker, fail, stripParens, q } = ctx;
  let temps = 0;

  // The operator and parts of an update statement, or undefined.
  function parts(update) {
    if (ts.isBinaryExpression(update)) {
      const kind = update.operatorToken.kind;
      const logical = kind === K.QuestionQuestionEqualsToken || kind === K.BarBarEqualsToken || kind === K.AmpersandAmpersandEqualsToken;
      const op = kind === K.AsteriskAsteriskEqualsToken ? '**=' : kind === K.EqualsToken ? undefined
        : ctx.assignment.get(kind) ?? (logical ? kind : undefined);
      return op && { op, left: update.left, right: update.right };
    }
    if ((ts.isPrefixUnaryExpression(update) || ts.isPostfixUnaryExpression(update))
        && (update.operator === K.PlusPlusToken || update.operator === K.MinusMinusToken)) {
      return { op: update.operator === K.PlusPlusToken ? '+=' : '-=', left: update.operand };
    }
    return undefined;
  }

  // Whether the program gives a field (or module `let`) another value anywhere but where its
  // object is constructed: code run by a key or value could then replace the collection.
  const reassigned = new Map();
  function reassignedSomewhere(declaration) {
    if (reassigned.has(declaration)) return reassigned.get(declaration);
    const name = declaration.name.getText();
    const symbol = checker.getSymbolAtLocation(declaration.name);
    let found = false;
    const inConstructor = node => {
      for (let at = node.parent; at; at = at.parent) {
        if (ts.isConstructorDeclaration(at)) return at.parent === declaration.parent;
        if (ts.isFunctionLike(at)) return false;
      }
      return false;
    };
    // `this.items = value` in a class that neither extends the field's class nor is extended by it
    // (an enclosing class, for a write in an arrow function) assigns another field.
    const bases = node => {
      const list = [node];
      for (let at = node; at && ts.isClassLike(at) && list.length < 64;) {
        const parent = at.heritageClauses?.find(clause => clause.token === K.ExtendsKeyword)?.types[0]?.expression;
        if (!parent) return list;
        const type = checker.getTypeAtLocation(parent).symbol?.valueDeclaration;
        if (!type || !ts.isClassLike(type) || list.includes(type)) return undefined;
        list.push(at = type);
      }
      return list;
    };
    const unrelated = node => {
      let at = node.parent;
      while (at && (!ts.isFunctionLike(at) && !ts.isClassLike(at) || ts.isArrowFunction(at))) at = at.parent;
      const owner = at && (ts.isClassLike(at) ? at : at.parent);
      if (!owner || !ts.isClassLike(owner) || !ts.isClassLike(declaration.parent)) return false;
      const above = bases(owner), up = bases(declaration.parent);
      return Boolean(above && up) && !above.includes(declaration.parent) && !up.includes(owner);
    };
    for (const file of ctx.sourceFiles()) {
      if (file.isDeclarationFile) continue;
      (function scan(node) {
        if (found) return;
        if (ts.isBinaryExpression(node) && ts.isAssignmentOperator(node.operatorToken.kind)) {
          const left = stripParens(node.left);
          if (ts.isPropertyAccessExpression(left) && left.name.text === name
              && !(left.expression.kind === K.ThisKeyword && (inConstructor(node) || unrelated(node)))) found = true;
          else if (ts.isElementAccessExpression(left) && ts.isStringLiteralLike(left.argumentExpression)
              && left.argumentExpression.text === name) found = true;
          else if (ts.isIdentifier(left) && checker.getSymbolAtLocation(left) === symbol) found = true;
          else if ((ts.isArrayLiteralExpression(left) || ts.isObjectLiteralExpression(left)) && left.getText().includes(name)) found = true;
        }
        // `Object.assign(this, patch)` and `for (this.items of lists)` assign too.
        if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'assign'
            && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === 'Object'
            && node.arguments.length && checker.getPropertyOfType(checker.getTypeAtLocation(node.arguments[0]), name)) found = true;
        if ((ts.isForOfStatement(node) || ts.isForInStatement(node)) && !ts.isVariableDeclarationList(node.initializer)
            && node.initializer.getText().includes(name)) found = true;
        ts.forEachChild(node, scan);
      })(file);
    }
    reassigned.set(declaration, found);
    return found;
  }

  // Whether code run by `parts` could give the field `receiver` names another collection.
  function replaceable(member, receiver, parts) {
    const declaration = member.decl ?? checker.getSymbolAtLocation(receiver.name)?.valueDeclaration;
    return parts.some(part => !ctx.runsNoCode(part)) && (!declaration?.name || reassignedSomewhere(declaration));
  }

  return { replaceable, update };

  function update(node, locals, statement) {
    if (!ts.isExpressionStatement(statement)) return undefined;
    const found = parts(node);
    if (!found) return undefined;
    const { op, left, right } = found;
    let access = stripParens(left);
    while (ts.isNonNullExpression(access)) access = stripParens(access.expression);
    const element = ts.isElementAccessExpression(access);
    if (!element && !ts.isPropertyAccessExpression(access) || q(access)) return undefined;
    const receiver = stripParens(access.expression);
    if (ctx.isDynamic(receiver)) return undefined;
    let base = receiver;
    while (ts.isNonNullExpression(base)) base = stripParens(base.expression);
    const symbol = ts.isIdentifier(base) && checker.getSymbolAtLocation(base);
    const local = symbol && locals.get(symbol);
    const receiverType = ctx.receiverType(receiver);
    const dictionary = Boolean(ctx.dictOf(receiverType)) && !ctx.symbolSignature(receiver);
    if (!dictionary && !(element && ctx.elementOf(receiverType))) return undefined;

    // The collection the entry is in: the IR reading it and writing it, and the state or field
    // that holds it. `prefix` names a handle once, before the key runs.
    const prefix = [];
    let input;
    let target;
    let localName;
    let holder;
    if (local && ctx.dictOf(ctx.definedOf(local.type) ?? local.type) && !ctx.handleAt(receiver, locals)) {
      if (local.parameter && !local.changes) fail(left, 'dictionary parameters are borrowed read-only; copy into a local first');
      if (ctx.definedOf(local.type)) fail(receiver, 'test the dictionary before changing it');
      localName = local.name;
    } else if (ctx.handleAt(receiver, locals)) {
      const object = ctx.definedReceiver(ctx.expression(receiver, locals), receiver);
      if (ctx.definedOf(object.type)) fail(receiver, 'changing a collection that may be missing is unsupported here; test it first');
      const name = '__tsr_keyed_' + (++temps);
      locals.set(Symbol(name), { name, type: object.type, mutable: false });
      prefix.push({ kind: 'let', name, type: object.type, mutable: false, value: object.ir });
      target = { kind: 'field', object: { kind: 'variable', name }, field: 'items' };
    } else if (dictionary && !local && ctx.stateCollectionAt(receiver)) {
      const state = ctx.stateCollectionAt(receiver);
      ctx.useData(state);
      target = { kind: 'static', name: state.irName };
      // (A module `let` can be given another dictionary.)
      if (!(state.declaration.parent.flags & ts.NodeFlags.Const)) holder = state.declaration;
    } else if (ctx.namedAccess(receiver)) {
      const member = ctx.memberAt(receiver, true);
      if (!member || !['field', 'static'].includes(member.kind) || ctx.handleOf(member.type) || !ctx.isCollection(member.type)) return undefined;
      localName = ctx.ctorFieldLocal(receiver.expression, member);
      if (localName && !dictionary) return undefined;
      if (!localName) {
        holder = member.decl ?? checker.getSymbolAtLocation(receiver.name)?.valueDeclaration;
        target = ctx.fieldTarget(receiver, member, locals);
      }
    } else {
      return undefined;
    }
    input = localName ? { kind: 'variable', name: localName } : { kind: 'load', target };
    const store = (key, value) => localName ? { kind: 'dictset', name: localName, key, value }
      : { kind: 'expr', value: { kind: 'mutate', target, op: dictionary ? 'dictset' : 'setindex', args: [key, value] } };
    if (!dictionary && ctx.insideCaughtBlock(left)) fail(left, 'an array element write inside a try block with a catch clause is unsupported');

    // The collection is named before the value runs: it must not be replaced meanwhile.
    for (const part of [element ? access.argumentExpression : undefined, right].filter(Boolean)) {
      if (holder && !ctx.runsNoCode(part) && reassignedSomewhere(holder) || symbol && ctx.assignedIn(symbol, part)) {
        fail(left, 'changing an entry needs a key and value that cannot replace the collection that holds it');
      }
    }

    const bound = [];
    const bind = (expressionNode, value, label) => {
      const name = label + (++temps);
      locals.set(Symbol(name), { name, type: value.type, mutable: false });
      prefix.push({ kind: 'let', name, type: value.type, mutable: false, value: value.ir });
      if (expressionNode) {
        ctx.chainValues.set(expressionNode, { type: value.type, ir: { kind: 'variable', name } });
        bound.push(expressionNode);
      }
      return { kind: 'variable', name };
    };
    try {
      let key;
      if (!element) key = UNITS(access.name.text);
      else {
        let index = ctx.expression(access.argumentExpression, locals);
        if (index.type !== 'f64' && !(dictionary && index.type === 'text')) {
          fail(access.argumentExpression, dictionary ? 'dictionary keys must be strings or numbers' : 'element writes need a numeric index');
        }
        if (!ctx.isPure(access.argumentExpression)) {
          const name = bind(access.argumentExpression, index, '__tsr_key_');
          index = { type: index.type, ir: name };
        }
        key = dictionary && index.type === 'f64' ? { kind: 'numbertext', value: index.ir } : index.ir;
      }
      const stored = dictionary ? ctx.dictOf(receiverType) : ctx.elementOf(receiverType);
      // The entry as stored: a missing one reads as `undefined`.
      const read = dictionary ? { type: ctx.dictRead(receiverType), ir: { kind: 'dictget', input, key } }
        : { type: ctx.definedOf(stored) ? stored : ctx.optionalType(stored), ir: { kind: 'arrayat', input, index: key } };
      if (typeof op === 'number') {
        const test = ctx.logicalCondition(op, read, access);
        if (ctx.constantOf(test) === false) return prefix;
        const assign = [store(key, ctx.coerce(ctx.owned(ctx.expression(right, locals), right), stored, right))];
        return [...prefix, ...(ctx.constantOf(test) === true ? assign : [{ kind: 'if', test, yes: assign }])];
      }
      const defined = ctx.definedOf(read.type);
      const old = bind(undefined, read, '__tsr_old_');
      const present = { kind: 'isundefined', value: old, negate: false };
      let base = { type: read.type, ir: old };
      const value = right ? ctx.expression(right, locals) : { type: 'f64', ir: { kind: 'literal', type: 'f64', value: '1' } };
      if (stored === 'f64' && value.type === 'f64') {
        if (defined === 'f64') base = { type: 'f64', ir: { kind: 'conditional', test: present, yes: { kind: 'nonfinite', value: 'nan' },
          no: { kind: 'unwrap', value: old } } };
        else if (read.type !== 'f64') fail(left, 'arithmetic assignment to an entry requires numbers');
      } else if (stored === 'text' && op === '+=') {
        if (defined === 'text') base = { type: 'text', ir: { kind: 'conditional', test: present, yes: UNITS('undefined'),
          no: { kind: 'unwrap', value: old } } };
        else if (read.type !== 'text') fail(left, 'arithmetic assignment to an entry requires numbers (or += on a string)');
      } else {
        fail(left, 'arithmetic assignment to an entry requires numbers (or += on a string)');
      }
      const next = stored === 'text' ? { kind: 'textconcat', left: base.ir, right: ctx.toText(value, right) }
        : op === '**=' ? { kind: 'pow', left: base.ir, right: value.ir }
          : { kind: 'binary', op: op.slice(0, -1), left: base.ir, right: value.ir };
      return [...prefix, store(key, next)];
    } finally {
      for (const expressionNode of bound) ctx.chainValues.delete(expressionNode);
    }
  }
}
