// Capture groups that take part in every match of a regular expression: `m[1]` of
// `/^(a+)b?/.exec(text)` is a string wherever `m` is a match, and of `/(a)|b/` may be undefined.
import ts from 'typescript';

// The numbers of those groups (0, the whole match, included), or undefined for a pattern not read here.
export function certainGroups(literal) {
  const end = literal.lastIndexOf('/');
  const pattern = literal.slice(1, end);
  if (literal.slice(end + 1).includes('v')) return undefined;
  const certain = new Set([0]);
  // One frame for each open group: the certain groups in it so far, and whether it has alternatives.
  const frames = [{ groups: [], alternatives: false, dropped: false }];
  let count = 0;
  for (let at = 0; at < pattern.length; at++) {
    const char = pattern[at];
    if (char === '\\') at++;
    else if (char === '[') {
      for (at++; at < pattern.length && pattern[at] !== ']'; at++) if (pattern[at] === '\\') at++;
    } else if (char === '|') frames.at(-1).alternatives = true;
    else if (char === '(') {
      const rest = pattern.slice(at + 1, at + 4);
      const captures = !rest.startsWith('?') || /^\?<[^=!]/u.test(rest);
      frames.push({ groups: [], alternatives: false, dropped: /^\?<?!/u.test(rest), number: captures ? ++count : undefined });
    } else if (char === ')') {
      const frame = frames.pop();
      if (!frames.length) return undefined;
      const optional = /^(?:[*?]|\{0*[,}])/u.test(pattern.slice(at + 1));
      if (frame.dropped || optional) continue;
      if (frame.number !== undefined) frames.at(-1).groups.push(frame.number);
      if (!frame.alternatives) frames.at(-1).groups.push(...frame.groups);
    }
  }
  if (frames.length !== 1) return undefined;
  if (!frames[0].alternatives) for (const group of frames[0].groups) certain.add(group);
  return certain;
}

// Whether `node` reads such a group: `m[1]` of a constant `m` made by `re.exec(text)` or
// `text.match(re)`, where `re` is a literal or a constant holding one.
export function readsCertainGroup(node, checker, isLibrary) {
  const bare = part => {
    while (ts.isParenthesizedExpression(part) || ts.isNonNullExpression(part)) part = part.expression;
    return part;
  };
  // What a constant holds.
  const held = part => {
    part = bare(part);
    if (!ts.isIdentifier(part)) return part;
    const declaration = checker.getSymbolAtLocation(part)?.valueDeclaration;
    return declaration && ts.isVariableDeclaration(declaration) && declaration.initializer
      && ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const ? bare(declaration.initializer) : part;
  };
  node = bare(node);
  if (!ts.isElementAccessExpression(node) || !ts.isNumericLiteral(node.argumentExpression)) return false;
  const call = held(node.expression);
  if (!ts.isCallExpression(call) || call.arguments.length !== 1 || !ts.isPropertyAccessExpression(call.expression)
      || !isLibrary(checker.getSymbolAtLocation(call.expression.name))) return false;
  const method = call.expression.name.text;
  if (method !== 'exec' && method !== 'match') return false;
  const regex = held(method === 'exec' ? call.expression.expression : call.arguments[0]);
  if (!ts.isRegularExpressionLiteral(regex)) return false;
  // (With the g flag, `match` gives the list of matches.)
  if (method === 'match' && /g[a-z]*$/u.test(regex.text)) return false;
  return Boolean(certainGroups(regex.text)?.has(Number(node.argumentExpression.text)));
}
