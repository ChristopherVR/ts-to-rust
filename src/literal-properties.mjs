// The classes src/literal-classes.mjs writes object literals as, and their objects' properties.
// JavaScript made such an object from a literal, so each property of it is its own and
// enumerable, in the literal's order: its data, its accessors (which `Object.values` and
// `JSON.stringify` call, and `util.inspect` shows as `[Getter]`) and its methods.
import ts from 'typescript';

export const LITERAL_CLASS = '__tsrObject';

// A conversion's message without the names of the classes written for object literals, which
// are not the program's: what they stand for, instead.
export function describeLiterals(message) {
  return message
    .replace(/\bclass<TsrObject\w*>/gu, 'an object literal written as a class')
    .replace(/\b(?:__tsrObject|TsrObject)\d+(?:_\d+)?\b/gu, 'the object literal')
    .replace(/\b__tsrShape\d+\b/gu, 'the inline object type');
}

export const isLiteralClass = info => Boolean(info?.node?.name?.text.startsWith(LITERAL_CLASS));

// The properties of an object of the literal class `info`, in order.
export function literalProperties(info) {
  const seen = new Set();
  const properties = [];
  for (const node of info.node.members) {
    // (The private and static members are the ones the other class rewrites add.)
    if (!node.name || !ts.isIdentifier(node.name) && !ts.isStringLiteral(node.name)) continue;
    const key = node.name.text;
    if (seen.has(key) || node.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.StaticKeyword)) continue;
    seen.add(key);
    const member = info.members.get(key);
    if (ts.isAccessor(node)) {
      properties.push({ key, kind: member.get && member.set ? 'accessor' : member.get ? 'get' : 'set', member });
    } else if (ts.isMethodDeclaration(node)) {
      const async = node.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.AsyncKeyword);
      properties.push({ key, kind: async ? 'async' : 'method', member });
    } else properties.push({ key, kind: 'field', member });
  }
  return properties;
}

// The same as entries of a field list (src/instance-properties.mjs): a data property is its
// field; a getter is read by calling `getter`; methods and setters without getters hold no
// value the lowering can copy.
export function literalFields(info, fields) {
  const byKey = new Map(fields.map(field => [field.key, field]));
  return literalProperties(info).map(({ key, kind, member }) => {
    if (kind === 'field') return byKey.get(key);
    if (kind === 'get' || kind === 'accessor') {
      return { key, type: member.getBinding.result, decl: member.get, getter: member.getBinding.name };
    }
    return { key, type: 'unit', absent: kind === 'set' ? 'a setter without a getter' : 'a method' };
  });
}

// `util.inspect`'s entry for a property that is not data.
export function inspectedProperty(key, kind) {
  const text = { get: '[Getter]', set: '[Setter]', accessor: '[Getter/Setter]',
    method: `[Function: ${key}]`, async: `[AsyncFunction: ${key}]` }[kind];
  return { field: '', key, v: { t: 'number' }, text };
}

// The expression reading the property `field` of `object`.
export const fieldRead = (field, object) => field.getter
  ? { kind: 'call', name: field.getter, args: [object] }
  : { kind: 'load', target: { kind: 'field', object, field: field.ir } };
