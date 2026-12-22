// A class expression used where it stands (`new (class { ... })()`, an argument, an element of an
// array, a property of an object literal) is declared by a `const` before its statement, where
// the compiler's other class support takes it. A class whose definition does something when it
// is evaluated (static members, static blocks, decorators, computed names, a computed base)
// moves only when nothing the statement evaluates before it does anything, and it is evaluated
// whenever the statement is.
import ts from 'typescript';

const K = ts.SyntaxKind;

const unwrapped = node => {
  while (ts.isParenthesizedExpression(node.parent)) node = node.parent;
  return node;
};

// The positions this moves a class expression from: what `new` constructs, an argument, an
// element of an array, a property of an object literal. Others (a binding's class, a function's
// result) are handled where they are.
function used(node) {
  const outer = unwrapped(node);
  const parent = outer.parent;
  return ts.isNewExpression(parent) || ts.isCallExpression(parent) && parent.arguments.includes(outer)
    || ts.isArrayLiteralExpression(parent)
    || ts.isPropertyAssignment(parent) && parent.initializer === outer && propertyKey(parent) !== undefined;
}

const propertyKey = property => (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))
  && property.name.text !== '__proto__' ? property.name.text : undefined;

// An expression whose evaluation does nothing but make a value.
const silent = node => ts.isLiteralExpression(node) || ts.isIdentifier(node) || node.kind === K.ThisKeyword
  || node.kind === K.TrueKeyword || node.kind === K.FalseKeyword || node.kind === K.NullKeyword
  || ts.isArrowFunction(node) || ts.isFunctionExpression(node)
  // (One that does something moves too, ahead of this one.)
  || ts.isClassExpression(node)
  || (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) && silent(node.expression)
  || ts.isArrayLiteralExpression(node) && node.elements.every(silent)
  || ts.isObjectLiteralExpression(node) && node.properties.every(property => ts.isShorthandPropertyAssignment(property)
    || ts.isMethodDeclaration(property) && !ts.isComputedPropertyName(property.name)
    || ts.isPropertyAssignment(property) && !ts.isComputedPropertyName(property.name) && silent(property.initializer));

// Whether `statement` evaluates `node` every time, after nothing that does anything.
function evaluatedFirst(node, statement) {
  for (let child = node; child !== statement; child = child.parent) {
    const parent = child.parent;
    let before;
    if (ts.isArrayLiteralExpression(parent)) before = parent.elements;
    else if (ts.isObjectLiteralExpression(parent)) {
      before = parent.properties;
      if (before.slice(0, before.indexOf(child)).every(property => ts.isShorthandPropertyAssignment(property)
          || ts.isMethodDeclaration(property) && !ts.isComputedPropertyName(property.name)
          || ts.isPropertyAssignment(property) && !ts.isComputedPropertyName(property.name) && silent(property.initializer))) continue;
      return false;
    } else if (ts.isCallExpression(parent) || ts.isNewExpression(parent)) {
      if (child === parent.expression) continue;
      if (!ts.isIdentifier(parent.expression)) return false;
      before = parent.arguments;
    } else if (ts.isVariableDeclarationList(parent)) {
      if (parent.declarations[0] !== child) return false;
      continue;
    } else if (ts.isPropertyAssignment(parent) || ts.isParenthesizedExpression(parent) || ts.isAsExpression(parent)
        || ts.isSatisfiesExpression(parent) || ts.isVariableDeclaration(parent) || ts.isVariableStatement(parent)
        || ts.isExpressionStatement(parent) || ts.isReturnStatement(parent)
        || ts.isPropertyAccessExpression(parent)) continue;
    else return false;
    if (!before.slice(0, before.indexOf(child)).every(silent)) return false;
  }
  return true;
}

const inert = node => !node.modifiers?.length
  && !(node.heritageClauses ?? []).some(clause => clause.token === K.ExtendsKeyword
    && clause.types.some(type => !ts.isIdentifier(type.expression)))
  && node.members.every(member => !ts.isClassStaticBlockDeclaration(member)
    && !member.modifiers?.some(modifier => modifier.kind === K.StaticKeyword || ts.isDecorator(modifier))
    && !(member.name && ts.isComputedPropertyName(member.name)));

// The statement before which the class may be declared: in a block or at module level, with no
// function or loop between, and naming nothing the statement itself declares.
function placeOf(node, checker) {
  let current = node;
  while (current.parent && !ts.isStatement(current)) {
    current = current.parent;
    if (ts.isFunctionLike(current) || ts.isClassLike(current)) return undefined;
  }
  if (!ts.isExpressionStatement(current) && !ts.isVariableStatement(current) && !ts.isReturnStatement(current)
      && !ts.isThrowStatement(current) && !ts.isIfStatement(current)) return undefined;
  if (!ts.isBlock(current.parent) && !ts.isSourceFile(current.parent) && !ts.isCaseClause(current.parent)
      && !ts.isDefaultClause(current.parent)) return undefined;
  let own = false;
  (function scan(child) {
    if (ts.isIdentifier(child)) {
      const declaration = checker.getSymbolAtLocation(child)?.valueDeclaration;
      if (declaration && declaration.getSourceFile() === current.getSourceFile()
          && declaration.pos >= current.pos && declaration.end <= current.end
          && !(declaration.pos >= node.pos && declaration.end <= node.end)) own = true;
    }
    ts.forEachChild(child, scan);
  })(node);
  return own ? undefined : current;
}

export function lowerClassExpressions({ checker, files, edits, fresh, classNames }) {
  let changed = false;
  for (const file of files) {
    (function visit(node) {
      if (ts.isClassExpression(node) && used(node)) {
        const statement = placeOf(node, checker);
        if (statement && (inert(node) || evaluatedFirst(unwrapped(node), statement))) {
          const name = fresh('anonymous_class');
          // An anonymous class has no name, but takes the property it is written as.
          const property = unwrapped(node).parent;
          const written = node.name?.text ?? (ts.isPropertyAssignment(property) ? propertyKey(property) : '');
          classNames?.set(`\0local\0${name}`, written);
          classNames?.set(`${file.fileName}\0${name}`, written);
          const at = statement.getStart(file);
          const list = edits.get(file);
          list.push({ start: at, end: at, text: `const ${name} = ${node.getText(file)};\n` });
          // With its parentheses: `new (class {})()` becomes `new name()`.
          const outer = unwrapped(node);
          list.push({ start: outer.getStart(file), end: outer.end, text: name });
          changed = true;
          return;
        }
      }
      ts.forEachChild(node, visit);
    })(file);
  }
  return changed;
}

// TypeScript infers one class for `[A, B]` or `flag ? A : B` when the classes look alike (and
// neither extends the other): such a declaration is given the type naming every class it holds.
export function annotateLookalikes({ checker, files, edits }) {
  let changed = false;
  const classNamed = node => {
    let symbol = ts.isIdentifier(node) ? checker.getSymbolAtLocation(node) : undefined;
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    const declaration = symbol?.valueDeclaration;
    if (!declaration) return undefined;
    if (ts.isClassDeclaration(declaration)) return ts.isSourceFile(declaration.parent) ? declaration : undefined;
    const value = ts.isVariableDeclaration(declaration) && declaration.parent.flags & ts.NodeFlags.Const
      && ts.isSourceFile(declaration.parent.parent.parent) && declaration.initializer;
    return value && ts.isClassExpression(value) ? value : undefined;
  };
  const extendsClass = (node, base) => {
    for (let current = node, seen = 0; current && seen < 100; seen++) {
      if (current === base) return true;
      const heritage = current.heritageClauses?.find(clause => clause.token === K.ExtendsKeyword)?.types[0];
      current = heritage && classNamed(heritage.expression);
    }
    return false;
  };
  // The class names a value holds and the arrays around them, or undefined for other values.
  const held = node => {
    if (ts.isParenthesizedExpression(node)) return held(node.expression);
    if (ts.isIdentifier(node)) {
      const declaration = classNamed(node);
      return declaration && { depth: 0, classes: new Map([[declaration, node.text]]) };
    }
    const parts = ts.isArrayLiteralExpression(node) ? node.elements
      : ts.isConditionalExpression(node) ? [node.whenTrue, node.whenFalse] : undefined;
    if (!parts?.length) return undefined;
    const found = parts.map(held);
    if (found.some(part => !part || part.depth !== found[0].depth)) return undefined;
    return { depth: found[0].depth + (ts.isArrayLiteralExpression(node) ? 1 : 0),
      classes: new Map(found.flatMap(part => [...part.classes])) };
  };
  // (JavaScript files take no annotations.)
  for (const file of [...files].filter(file => /\.[cm]?tsx?$/u.test(file.fileName))) {
    (function visit(node) {
      ts.forEachChild(node, visit);
      if (!ts.isVariableDeclaration(node) || node.type || !node.initializer || !ts.isIdentifier(node.name)) return;
      const value = held(node.initializer);
      if (!value || value.classes.size < 2) return;
      let type = checker.getTypeAtLocation(node.name);
      for (let depth = 0; depth < value.depth && type; depth++) {
        type = checker.isArrayType(type) ? checker.getTypeArguments(type)[0] : undefined;
      }
      if (!type) return;
      const named = (type.isUnion() ? type.types : [type]).map(part => part.symbol?.valueDeclaration).filter(Boolean);
      if ([...value.classes.keys()].every(declaration => named.some(base => extendsClass(declaration, base)))) return;
      const union = [...new Set(value.classes.values())].map(name => `typeof ${name}`).join(' | ');
      const text = value.depth ? `(${union})${'[]'.repeat(value.depth)}` : union;
      edits.get(file).push({ start: node.name.end, end: node.name.end, text: `: ${text}` });
      changed = true;
    })(file);
  }
  return changed;
}
