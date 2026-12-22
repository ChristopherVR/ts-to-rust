// A class expression used where it stands (`new (class { ... })()`, an argument, an element of an
// array) is declared by a `const` before its statement, where the compiler's other class
// support takes it. Only classes whose definition does nothing observable move: no static
// members, static blocks, decorators or computed names, and no base but a plain name.
import ts from 'typescript';

const K = ts.SyntaxKind;

const unwrapped = node => {
  while (ts.isParenthesizedExpression(node.parent)) node = node.parent;
  return node;
};

// The positions this moves a class expression from: what `new` constructs, an argument, an
// element of an array. Others (a binding's class, a function's result) are handled where they are.
function used(node) {
  const outer = unwrapped(node);
  const parent = outer.parent;
  return ts.isNewExpression(parent) || ts.isCallExpression(parent) && parent.arguments.includes(outer)
    || ts.isArrayLiteralExpression(parent);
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
      if (ts.isClassExpression(node) && used(node) && inert(node)) {
        const statement = placeOf(node, checker);
        if (statement) {
          const name = fresh('anonymous_class');
          // An anonymous class has no name.
          classNames?.set(`\0local\0${name}`, node.name?.text ?? '');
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
