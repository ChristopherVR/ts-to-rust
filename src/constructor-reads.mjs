// `x.constructor.name` and `x.constructor === C` of an object of a class of the program (`this`
// among them): the object's class is found with `instanceof` tests, deepest class first.
import ts from 'typescript';

const K = ts.SyntaxKind;

export function createConstructorReads({ typeAt, checker, classes, builtin, value, nameOf, targetOf, fresh }) {
  // The program's classes an object statically of `node`'s class may be of, deepest first.
  function candidates(node) {
    const type = checker.getNonNullableType(typeAt(node));
    const declared = type.symbol?.valueDeclaration;
    if (!declared || !ts.isClassLike(declared)) return undefined;
    const all = classes().filter(info => info.node && !info.synthetic);
    const found = all.filter(info => {
      for (let current = info; current; current = current.base) if (current.node === declared) return true;
      return false;
    });
    const concrete = found.filter(info => !info.abstract);
    return concrete.length ? concrete.sort((a, b) => b.depth - a.depth) : undefined;
  }

  // The operand of `operand.constructor`, when it is an object of known classes.
  function constructorOf(node) {
    while (ts.isParenthesizedExpression(node)) node = node.expression;
    if (!ts.isPropertyAccessExpression(node) || node.questionDotToken || node.name.text !== 'constructor') return undefined;
    const found = candidates(node.expression);
    return found && { operand: node.expression, classes: found };
  }

  // `pick(info)` of the object's class, evaluating the object once.
  function chosen(read, locals, pick) {
    const object = value(read.operand, locals);
    if (!/^class<.*>$/u.test(object.type)) return undefined;
    const name = fresh();
    const held = { kind: 'variable', name };
    const picked = read.classes.slice(0, -1).reduceRight((no, info) => ({ kind: 'conditional',
      test: { kind: 'instanceof', value: held, class: info.name }, yes: pick(info), no }), pick(read.classes.at(-1)));
    return { kind: 'bind', name, value: object.ir, then: picked };
  }

  const text = string => ({ kind: 'textliteral', units: Array.from(string, c => c.charCodeAt(0)) });
  const bool = truth => ({ kind: 'literal', type: 'bool', value: String(truth) });

  return function constructorRead(node, locals) {
    if (ts.isPropertyAccessExpression(node) && !node.questionDotToken && node.name.text === 'name') {
      const read = constructorOf(node.expression);
      const ir = read && chosen(read, locals, info => text(nameOf(info)));
      return ir && { type: 'text', ir };
    }
    if (!ts.isBinaryExpression(node)) return undefined;
    const equal = node.operatorToken.kind === K.EqualsEqualsEqualsToken;
    if (!equal && node.operatorToken.kind !== K.ExclamationEqualsEqualsToken) return undefined;
    // `a.constructor === b.constructor`: each object's class, numbered.
    const sides = [constructorOf(node.left), constructorOf(node.right)];
    if (sides[0] && sides[1]) {
      const all = classes();
      const [left, right] = sides.map(read => chosen(read, locals,
        info => ({ kind: 'literal', type: 'f64', value: String(all.indexOf(info)) })));
      return left && right && { type: 'bool', ir: { kind: 'binary', op: equal ? '===' : '!==', left, right } };
    }
    for (const [left, right] of [[node.left, node.right], [node.right, node.left]]) {
      const read = constructorOf(left);
      const target = read && ts.isIdentifier(right) && !builtin(right) && targetOf(right);
      if (!target) continue;
      // Only an object of the class itself, not of a subclass, has it as its constructor.
      const ir = chosen(read, locals, info => bool((info.node === target) === equal));
      return ir && { type: 'bool', ir };
    }
    return undefined;
  };
}
