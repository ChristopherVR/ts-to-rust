// Element writes at an index not shown to be an array index (see docs/language/arrays.md#any-index).
//
// `items[i] = v` with `i` known only at run time sets an element when `i` is an array index (an
// integer from 0) and a plain property otherwise (`items[-1]`, `items[1.5]`, `items[NaN]`), which
// no array of the compiled program holds. A program that is otherwise refused for such a write is
// written this way first (and checked again):
//
//   if (Number.isInteger(i) && i >= 0 && i < 4294967295) items[i] = v;
//   else properties[String(i)] = v;
//
// The write under the test is then proved as any other (src/array-bounds.mjs), or makes the array
// one with holes (src/holes.mjs). `properties` is a dictionary beside the array (a `#private`
// field, or a `const` after a local), and every read of the array at an index not shown to be an
// array index is written to read it for such an index. Where no read can, there is nothing to keep:
// the property is never seen, and only the value is evaluated.
//
// The array is a class field or a `const` local or module constant whose every use is one of these:
// an element access, `.length`, a method that neither returns the array itself nor hands it to a
// callback, `for...of`, a spread, `Array.from` or `JSON.stringify`. Anything else (storing or
// passing the array, `in`, `Object.keys`, console output of it or of an object holding it) could
// see the properties, and keeps the program refused.
import ts from 'typescript';
import { createBounds } from './array-bounds.mjs';
import { rebuild } from './binding-rewrite.mjs';
import { projectModules } from './class-rewrite.mjs';
import { evaluatedTextsOf } from './const-eval.mjs';

const K = ts.SyntaxKind;
// The refusals a rewrite can lift.
const REFUSALS = /an element write whose index may be past the end|needs an element write whose index is an integer from 0|a write past the end of an array would leave holes|a hole and undefined would be told apart|may hold holes, which needs an array of defined elements|a write at an index that may be past the end\) needs|new Array\(n\) without a fill\) (cannot|needs)|new Array\(n\)\.fill\(value\) supports|unsupported result type: any\[\]/u;
export const liftsIndexRefusal = error => REFUSALS.test(error?.message ?? '');
// Those of an array that could have holes, which a dense array has not: also of what becomes of it.
export const refusesHoles = error => liftsIndexRefusal(error) || /an array that may have holes \(/u.test(error?.message ?? '');

// Array methods that neither give the array itself to other code nor see its plain properties.
const PLAIN_METHODS = new Set(['push', 'pop', 'shift', 'unshift', 'splice', 'slice', 'concat', 'indexOf', 'lastIndexOf',
  'includes', 'join', 'at', 'keys', 'values', 'entries', 'toSorted', 'toReversed', 'toSpliced', 'with', 'flat']);
// Callback methods: the array is their callback's third argument (`reduce`'s fourth).
const CALLBACKS = new Set(['forEach', 'map', 'filter', 'some', 'every', 'find', 'findIndex', 'findLast', 'findLastIndex', 'flatMap', 'reduce', 'reduceRight']);
// Methods that treat a hole otherwise than a stored `undefined` (skipping it, or keeping it in the
// array they make).
const TELLS_HOLES = new Set(['forEach', 'map', 'filter', 'some', 'every', 'reduce', 'reduceRight', 'flatMap', 'flat', 'indexOf', 'lastIndexOf',
  'slice', 'concat', 'splice', 'keys']);
// Methods that give the array back: only where their value is not read.
const ITSELF = new Set(['sort', 'reverse', 'fill', 'copyWithin']);

const strip = node => {
  while (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) || ts.isAsExpression(node)
    || ts.isSatisfiesExpression?.(node)) node = node.expression;
  return node;
};
const outermost = node => {
  while (node.parent && (ts.isParenthesizedExpression(node.parent) || ts.isNonNullExpression(node.parent)
    || ts.isAsExpression(node.parent) || ts.isSatisfiesExpression?.(node.parent))) node = node.parent;
  return node;
};
const isAssignmentTarget = node => ts.isBinaryExpression(node.parent) && node.parent.left === node
  && ts.isAssignmentOperator(node.parent.operatorToken.kind);
const isUpdate = node => (ts.isPrefixUnaryExpression(node.parent) || ts.isPostfixUnaryExpression(node.parent))
  && (node.parent.operator === K.PlusPlusToken || node.parent.operator === K.MinusMinusToken);

// The program with its filled arrays typed and its element writes at any index written as above,
// or undefined where there is nothing it can write.
export function rewriteIndexWrites(program, entry, host, errorsOf) {
  let current = program;
  for (const planned of [filledArrays, plan]) {
    const checker = current.getTypeChecker();
    const files = [...projectModules(current, checker, current.getSourceFile(entry.fileName))];
    const edits = planned(current, checker, files);
    if (!edits.size) continue;
    const evaluated = new Map(evaluatedTextsOf(current) ?? []);
    for (const file of edits.keys()) if (!evaluated.has(file.fileName)) evaluated.set(file.fileName, file.text);
    const next = rebuild(current, host, edits, evaluated);
    if (!errorsOf(next).length) current = next;
  }
  return current === program ? undefined : current;
}

// `Array(n).fill(0)` has the type `any[]`: where the program still checks with the fill value's
// type written (`Array<number>(n)`), it means that.
function filledArrays(program, checker, files) {
  const edits = new Map();
  for (const file of files) {
    (function scan(node) {
      ts.forEachChild(node, scan);
      if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression) || node.expression.name.text !== 'fill'
          || node.arguments.length !== 1) return;
      const made = strip(node.expression.expression);
      if (!(ts.isNewExpression(made) || ts.isCallExpression(made)) || !ts.isIdentifier(made.expression) || made.expression.text !== 'Array'
          || made.typeArguments || made.arguments?.length !== 1) return;
      const declaration = checker.getSymbolAtLocation(made.expression)?.declarations?.[0];
      if (!declaration || !program.isSourceFileDefaultLibrary(declaration.getSourceFile())) return;
      const element = checker.getIndexTypeOfType(checker.getTypeAtLocation(made), ts.IndexKind.Number);
      if (!element || !(element.flags & ts.TypeFlags.Any)) return;
      const value = checker.getTypeAtLocation(node.arguments[0]);
      const name = value.flags & ts.TypeFlags.NumberLike ? 'number' : value.flags & ts.TypeFlags.StringLike ? 'string'
        : value.flags & ts.TypeFlags.BooleanLike ? 'boolean' : undefined;
      if (!name) return;
      const list = edits.get(file) ?? edits.set(file, []).get(file);
      // (`Array(n)` is `new Array(n)`, which takes the type written.)
      if (ts.isCallExpression(made)) list.push({ start: made.getStart(), end: made.getStart(), text: 'new ', origin: made.getStart() });
      list.push({ start: made.expression.end, end: made.expression.end, text: `<${name}>` });
    })(file);
  }
  return edits;
}

function plan(program, checker, files) {
  const isLibrary = file => program.isSourceFileDefaultLibrary(file);
  const bounds = createBounds({ checker, isLibrary, sourceFiles: () => files });
  const symbolOf = node => {
    const symbol = checker.getSymbolAtLocation(node);
    return symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  };
  const isLibraryName = node => {
    const declaration = ts.isIdentifier(node) && symbolOf(node)?.declarations?.[0];
    return Boolean(declaration && isLibrary(declaration.getSourceFile()));
  };
  const visit = (node, found) => {
    found(node);
    ts.forEachChild(node, child => visit(child, found));
  };

  // The declaration that holds the array an expression names: a class field (`this.items`,
  // `box.items`), a `const` local of a function or a module's own `const`.
  function holderOf(node) {
    node = strip(node);
    if (ts.isPropertyAccessExpression(node) && !node.questionDotToken) {
      const declaration = symbolOf(node.name)?.valueDeclaration;
      return declaration && ts.isPropertyDeclaration(declaration) && ts.isClassDeclaration(declaration.parent) && declaration.parent.name
        && !declaration.modifiers?.some(m => m.kind === K.StaticKeyword || m.kind === K.AccessorKeyword) ? declaration : undefined;
    }
    if (!ts.isIdentifier(node)) return undefined;
    const declaration = symbolOf(node)?.valueDeclaration;
    if (!declaration || !ts.isVariableDeclaration(declaration) || !ts.isIdentifier(declaration.name) || !declaration.initializer
        || !(declaration.parent.flags & ts.NodeFlags.Const) || !ts.isVariableStatement(declaration.parent.parent)) return undefined;
    // Or module data other modules are not given.
    const statement = declaration.parent.parent;
    if (!ts.isBlock(statement.parent)
        && !(ts.isSourceFile(statement.parent) && !statement.modifiers?.some(m => m.kind === K.ExportKeyword))) return undefined;
    return declaration;
  }
  const elementType = node => {
    const type = checker.getNonNullableType(checker.getTypeAtLocation(node));
    return checker.isArrayType(type) ? checker.getTypeArguments(type)[0] : undefined;
  };
  const dynamic = type => Boolean(type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.TypeParameter));
  // Elements that admit `undefined` and not `null`: a hole read as a stored `undefined` differs only
  // where the program tells the two apart.
  const mayBeUndefined = type => {
    const parts = type.isUnion() ? type.types : [type];
    return parts.some(part => part.flags & ts.TypeFlags.Undefined) && !parts.some(part => part.flags & ts.TypeFlags.Null);
  };

  // An expression that reads the same value however often it runs, running no code of the program.
  function pure(node) {
    node = strip(node);
    if (ts.isIdentifier(node) || ts.isNumericLiteral(node) || ts.isStringLiteral(node) || node.kind === K.ThisKeyword) return true;
    if (ts.isPropertyAccessExpression(node)) {
      const symbol = symbolOf(node.name);
      return !(symbol && symbol.flags & ts.SymbolFlags.Accessor && !symbol.declarations?.every(d => isLibrary(d.getSourceFile()))) && pure(node.expression);
    }
    if (ts.isPrefixUnaryExpression(node)) return node.operator !== K.PlusPlusToken && node.operator !== K.MinusMinusToken && pure(node.operand);
    if (ts.isBinaryExpression(node)) return !ts.isAssignmentOperator(node.operatorToken.kind) && node.operatorToken.kind !== K.CommaToken
      && pure(node.left) && pure(node.right);
    if (ts.isCallExpression(node)) {
      const callee = strip(node.expression);
      return ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && callee.expression.text === 'Math'
        && isLibraryName(callee.expression) && node.arguments.every(pure);
    }
    return false;
  }
  // `i++`, `this.top++`, `--n`: an index that changes a number as it is read.
  const counting = node => {
    node = strip(node);
    return (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
      && (node.operator === K.PlusPlusToken || node.operator === K.MinusMinusToken) && pure(node.operand);
  };

  // The writes that need the test: `holder[key] = value;` of an index not shown to be one.
  const writes = [];
  for (const file of files) {
    visit(file, node => {
      if (!ts.isBinaryExpression(node) || node.operatorToken.kind !== K.EqualsToken || !ts.isExpressionStatement(node.parent)) return;
      let access = node.left;
      while (ts.isParenthesizedExpression(access)) access = access.expression;
      if (!ts.isElementAccessExpression(access) || access.questionDotToken) return;
      const element = elementType(access.expression);
      const key = access.argumentExpression;
      if (!element || dynamic(element) || !(checker.getTypeAtLocation(key).flags & ts.TypeFlags.NumberLike)) return;
      const holder = holderOf(access.expression);
      if (!holder || !(pure(key) || counting(key)) || bounds.within(access)) return;
      writes.push({ node, access, holder, element, index: bounds.isIndex(access) });
    });
  }
  if (!writes.length) return new Map();

  // Every use of each holder's array: the reads that need the properties, and whether anything
  // else could see them.
  const holders = new Map();
  for (const write of writes) holders.set(write.holder, holders.get(write.holder) ?? { writes: [], reads: [], assigns: [], seen: false,
    holes: !mayBeUndefined(write.element) });
  for (const write of writes) holders.get(write.holder).writes.push(write);
  for (const file of files) {
    visit(file, node => {
      const name = ts.isPropertyAccessExpression(node) ? node.name : ts.isIdentifier(node) ? node : undefined;
      if (!name) return;
      // (A name inside its property access is that access; a declaration's own name is no use.)
      if (ts.isIdentifier(node) && ts.isPropertyAccessExpression(node.parent) && node.parent.name === node) return;
      let symbol = symbolOf(name);
      if (ts.isIdentifier(node) && ts.isShorthandPropertyAssignment(node.parent)) symbol = checker.getShorthandAssignmentValueSymbol(node.parent);
      const holder = symbol?.valueDeclaration;
      const state = holder && holders.get(holder);
      if (!state || holder.name === node) return;
      use(node, state, holder);
    });
    // A destructured field names the array again.
    visit(file, node => {
      if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
        const property = node.propertyName ?? node.name;
        const symbol = ts.isIdentifier(property) && checker.getTypeAtLocation(node.parent).getProperty(property.text);
        const state = symbol?.valueDeclaration && holders.get(symbol.valueDeclaration);
        if (state) state.seen = true;
      }
    });
  }

  function use(node, state, holder) {
    const site = outermost(node);
    const parent = site.parent;
    const value = outer => {
      const above = outermost(outer).parent;
      return !ts.isExpressionStatement(above);
    };
    if (ts.isElementAccessExpression(parent) && parent.expression === site) {
      const access = outermost(parent);
      if (isAssignmentTarget(access)) {
        // (A compound write reads the property first.)
        if (access.parent.operatorToken.kind !== K.EqualsToken && !bounds.isIndex(parent)) state.seen = true;
        else if (!state.writes.some(write => write.access === parent) && !bounds.isIndex(parent) && !bounds.within(parent)) state.seen = true;
        return;
      }
      if (isUpdate(access)) {
        if (!bounds.isIndex(parent)) state.seen = true;
        return;
      }
      if (ts.isDeleteExpression(access.parent)) { state.seen = true; return; }
      if (!(checker.getTypeAtLocation(parent.argumentExpression).flags & ts.TypeFlags.NumberLike)) { state.seen = true; return; }
      if (bounds.isIndex(parent) || bounds.reads(parent)) return;
      // (An optional call or a call of the element would take the dictionary as its receiver.)
      if (ts.isCallExpression(access.parent) && access.parent.expression === access || parent.questionDotToken
          || !pure(parent.argumentExpression)) state.seen = true;
      else state.reads.push(parent);
      return;
    }
    if (ts.isPropertyAccessExpression(parent) && parent.expression === site) {
      const access = outermost(parent);
      const method = parent.name.text;
      if (method === 'length') return;
      const call = access.parent;
      if (!ts.isCallExpression(call) || call.expression !== access) { state.seen = true; return; }
      if (TELLS_HOLES.has(method)) state.holes = true;
      if (PLAIN_METHODS.has(method)) return;
      if (ITSELF.has(method)) { if (value(call)) state.seen = true; return; }
      if (CALLBACKS.has(method)) {
        const callback = call.arguments[0] && strip(call.arguments[0]);
        const limit = method === 'reduce' || method === 'reduceRight' ? 3 : 2;
        if (!callback || !(ts.isArrowFunction(callback) || ts.isFunctionExpression(callback)) || callback.parameters.length > limit
            || callback.parameters.some(p => p.dotDotDotToken)) state.seen = true;
        return;
      }
      state.seen = true;
      return;
    }
    if (ts.isForOfStatement(parent) && parent.expression === site) return;
    if (ts.isSpreadElement(parent) && ts.isArrayLiteralExpression(parent.parent)) return;
    if (ts.isCallExpression(parent) && parent.arguments.length === 1 && parent.arguments[0] === site) {
      const callee = strip(parent.expression);
      if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && isLibraryName(callee.expression)
          && (callee.expression.text === 'Array' && callee.name.text === 'from'
            || callee.expression.text === 'JSON' && callee.name.text === 'stringify')) return;
    }
    // The field given another array (a new one, which has no properties).
    if (isAssignmentTarget(site) && parent.operatorToken.kind === K.EqualsToken && ts.isExpressionStatement(parent.parent)
        && fresh(parent.right)) {
      state.assigns.push(parent);
      return;
    }
    state.seen = true;
  }
  // An expression that makes a new array.
  function fresh(node) {
    node = strip(node);
    if (ts.isArrayLiteralExpression(node)) return true;
    if (!ts.isCallExpression(node) && !ts.isNewExpression(node)) return false;
    const callee = strip(node.expression);
    if (ts.isIdentifier(callee)) return callee.text === 'Array' && isLibraryName(callee);
    if (!ts.isPropertyAccessExpression(callee)) return false;
    if (ts.isIdentifier(callee.expression) && callee.expression.text === 'Array' && isLibraryName(callee.expression)) return true;
    return ['map', 'filter', 'slice', 'concat', 'flatMap', 'toSorted', 'toReversed', 'toSpliced', 'with'].includes(callee.name.text)
      && Boolean(elementType(callee.expression)) || callee.name.text === 'fill' && fresh(callee.expression);
  }

  // Whether console output (or a deep comparison or clone) may show an object holding the array
  // of a field, or the program's uncaught errors may.
  const inspected = new Map();
  function shown(holder) {
    if (!ts.isPropertyDeclaration(holder)) return false;
    if (inspected.has(holder)) return inspected.get(holder);
    const field = symbolOf(holder.name);
    const owner = checker.getDeclaredTypeOfSymbol(symbolOf(holder.parent.name));
    const derives = type => type.symbol?.name === 'Error' || (type.isClassOrInterface() && checker.getBaseTypes(type).some(derives));
    let found = derives(owner);
    const reaches = (type, seen) => {
      if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return true;
      if (seen.has(type) || seen.size > 200) return seen.size > 200;
      seen.add(type);
      if (type.isUnion() || type.isIntersection()) return type.types.some(part => reaches(part, seen));
      if (type.flags & ts.TypeFlags.TypeParameter) return true;
      if (!(type.flags & ts.TypeFlags.Object)) return false;
      if (checker.getTypeArguments(type).some(part => reaches(part, seen))) return true;
      if (type.symbol?.declarations?.every(d => isLibrary(d.getSourceFile()))) return false;
      return type.getProperties().some(property => {
        if (property === field) return true;
        if (property.flags & (ts.SymbolFlags.Method | ts.SymbolFlags.Function)) return false;
        const at = property.valueDeclaration ?? holder;
        if (ts.getCombinedModifierFlags(at) & ts.ModifierFlags.Private && at.name && ts.isPrivateIdentifier(at.name)) return false;
        return reaches(checker.getTypeOfSymbolAtLocation(property, at), seen);
      }) || [ts.IndexKind.String, ts.IndexKind.Number].some(kind => {
        const index = checker.getIndexTypeOfType(type, kind);
        return index && reaches(index, seen);
      });
    };
    for (const file of files) {
      visit(file, node => {
        if (found || !ts.isCallExpression(node)) return;
        const callee = strip(node.expression);
        const name = ts.isPropertyAccessExpression(callee) ? callee.name.text : ts.isIdentifier(callee) ? callee.text : '';
        const console_ = ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && callee.expression.text === 'console';
        if (console_ || ['inspect', 'format', 'isDeepStrictEqual', 'structuredClone', 'deepStrictEqual', 'deepEqual', 'entries', 'values'].includes(name)
            && !(ts.isPropertyAccessExpression(callee) && elementType(callee.expression))) {
          if (node.arguments.some(argument => reaches(checker.getTypeAtLocation(argument), new Set()))) found = true;
        }
      });
    }
    inspected.set(holder, found);
    return found;
  }

  // `new Array(n)` (or `Array(n)`) without a fill.
  const emptied = node => {
    node = strip(node);
    return (ts.isNewExpression(node) || ts.isCallExpression(node)) && ts.isIdentifier(node.expression) && node.expression.text === 'Array'
      && isLibraryName(node.expression) && node.arguments?.length === 1 && !ts.isSpreadElement(node.arguments[0])
      && Boolean(checker.getTypeAtLocation(node.arguments[0]).flags & ts.TypeFlags.NumberLike) ? node : undefined;
  };

  const typeText = (type, at) => checker.typeToString(type, at, ts.TypeFormatFlags.NoTruncation);
  const nameable = text => !/[<{(]|import\(|typeof /u.test(text) || /^\(?[\w |]+\)?$/u.test(text);
  // A value that is the same before and after the gap below its index is filled.
  const settled = node => {
    node = strip(node);
    return ts.isIdentifier(node) || ts.isStringLiteralLike(node) || ts.isNumericLiteral(node)
      || [K.TrueKeyword, K.FalseKeyword, K.NullKeyword].includes(node.kind)
      || ts.isPrefixUnaryExpression(node) && ts.isNumericLiteral(node.operand);
  };

  const edits = new Map();
  const editsOf = file => edits.get(file) ?? (edits.set(file, []), edits.get(file));
  let counter = 0;
  for (const [holder, state] of holders) {
    // An array another name holds as well (`const b = a`, a field given module data) would show
    // the properties and the filled gaps there.
    if (holder.initializer && !fresh(holder.initializer)) continue;
    // A hole reads as a stored `undefined` where the elements admit it and nothing tells them
    // apart: the array stays dense, a write past its end first filling the gap.
    const filled = !state.holes && !(ts.isPropertyDeclaration(holder) && shown(holder));
    if (!filled) state.writes = state.writes.filter(write => !write.index);
    if (filled && state.writes.some(write => !settled(write.node.right) && (state.assigns.length || !nameable(typeText(write.element, holder))))) continue;
    if (!state.writes.length || state.seen || (ts.isVariableDeclaration(holder) ? state.assigns.length : shown(holder))) continue;
    // An element of the array read on the way into its own write keeps its place.
    if (state.reads.some(read => state.writes.some(write => read.pos >= write.node.pos && read.end <= write.node.end))) continue;
    const element = state.writes[0].element;
    const field = ts.isPropertyDeclaration(holder);
    const kept = state.reads.length > 0;
    let name;
    if (kept) {
      // The dictionary's element type, as the field or local can name it.
      const type = typeText(element, holder);
      if (!nameable(type)) continue;
      name = (field ? '#' : '') + `__tsr_properties${++counter}`;
      if (field) {
        // Only the class can reach a `#private` field.
        if (state.reads.some(read => !within(read, holder.parent)) || state.writes.some(write => !within(write.node, holder.parent))
            || state.assigns.some(assign => !within(assign, holder.parent))) continue;
        editsOf(holder.getSourceFile()).push({ start: holder.getStart(), end: holder.getStart(), text: `${name}: Record<string, ${type}> = {};\n  ` });
      } else {
        const statement = holder.parent.parent;
        editsOf(holder.getSourceFile()).push({ start: statement.end, end: statement.end, text: ` const ${name}: Record<string, ${type}> = {};` });
      }
    }
    const companion = node => field ? `${strip(node).expression.getText()}.${name}` : name;
    const isIndex = key => `Number.isInteger(${key}) && ${key} >= 0 && ${key} < 4294967295`;
    const fill = creation => filled && emptied(creation) ? '.fill(undefined)' : '';
    if (filled && holder.initializer && emptied(holder.initializer)) {
      editsOf(holder.getSourceFile()).push({ start: holder.initializer.end, end: holder.initializer.end, text: '.fill(undefined)' });
    }
    // Another array for the field: it has no properties, and `new Array(n)` is filled.
    for (const assign of state.assigns) {
      const statement = assign.parent;
      const reset = kept ? ` ${companion(assign.left)} = {};` : '';
      if (!reset && !fill(assign.right)) continue;
      editsOf(statement.getSourceFile()).push({ start: statement.getStart(), end: statement.end,
        text: `{ ${assign.getText()}${fill(assign.right)};${reset} }`, origin: statement.getStart() });
    }
    for (const { node, access, index } of state.writes) {
      const file = node.getSourceFile();
      let key = access.argumentExpression.getText();
      let before = '';
      // (The bounds proofs follow names and literals: anything else is read once into a name.)
      if (!ts.isIdentifier(access.argumentExpression) && !ts.isNumericLiteral(access.argumentExpression)) {
        const temporary = `__tsr_index${++counter}`;
        before = `const ${temporary} = ${key}; `;
        key = temporary;
      }
      const target = access.expression.getText();
      let value = node.right.getText();
      // Filling the gap comes after the value: it may read the array, or throw.
      if (filled && !settled(node.right)) {
        const temporary = `__tsr_value${++counter}`;
        before += `const ${temporary}: ${typeText(element, holder)} = ${value}; `;
        value = temporary;
      }
      const otherwise = kept ? ` else ${companion(access.expression)}[String(${key})] = ${value};`
        : pure(node.right) ? '' : ` else { ${value}; }`;
      const gap = filled ? `while (${target}.length < ${key}) { ${target}.push(undefined); } ` : '';
      const stored = `${gap}${target}[${key}] = ${value};`;
      const statement = node.parent;
      editsOf(file).push({ start: statement.getStart(), end: statement.end,
        text: index ? `{ ${before}${stored} }` : `{ ${before}if (${isIndex(key)}) { ${stored} }${otherwise} }`, origin: statement.getStart() });
    }
    if (!kept) continue;
    for (const read of state.reads) {
      const key = read.argumentExpression.getText();
      editsOf(read.getSourceFile()).push({ start: read.getStart(), end: read.end,
        text: `(${isIndex(key)} ? ${read.getText()} : ${companion(read.expression)}[String(${key})])`, origin: read.getStart() });
    }
  }
  return edits;
}

const within = (node, outer) => node.getSourceFile() === outer.getSourceFile() && node.pos >= outer.pos && node.end <= outer.end;
