// String methods beyond the plain text operations (docs/language/strings.md): the identity
// methods, the HTML methods of Annex B, `String()`, and `toLocaleUpperCase` /
// `toLocaleLowerCase` with the rules of the requested or default locale
// (native/src/host/case.rs).

// Annex B's CreateHTML: the element, and the attribute its argument gives.
const HTML_METHODS = { anchor: ['a', 'name'], big: ['big'], blink: ['blink'], bold: ['b'], fixed: ['tt'],
  fontcolor: ['font', 'color'], fontsize: ['font', 'size'], italics: ['i'], link: ['a', 'href'],
  small: ['small'], strike: ['strike'], sub: ['sub'], sup: ['sup'] };
// Methods whose last argument, when the literal `undefined`, is as if omitted.
const OPTIONAL_LAST = new Set(['includes', 'startsWith', 'endsWith', 'indexOf', 'lastIndexOf', 'split', 'padStart', 'padEnd']);
// The languages whose case mapping is not the default one (lower case Greek is).
const TAILORED = upper => new Set(upper ? ['tr', 'az', 'lt', 'el'] : ['tr', 'az', 'lt']);

export function createStringMethods({ ts, expression, fail, stripAssertions, isUndefined, textLiteral, toText, tempName }) {
  const plain = (op, input, args = []) => ({ kind: 'textop', op, input, args });
  const host = (op, ...args) => ({ kind: 'host', op, args });
  const bool = value => ({ kind: 'literal', type: 'bool', value: String(value) });
  const bind = (name, value, then) => ({ kind: 'bind', name, value, then });

  // `text.name(a, undefined)` as `text.name(a)`.
  function withoutUndefinedTail(node, name) {
    const last = node.arguments.length === 2 && node.arguments[1];
    if (!last || !OPTIONAL_LAST.has(name) || last.kind === ts.SyntaxKind.NullKeyword || !isUndefined(last)) return node;
    return Object.create(node, { arguments: { value: node.arguments.slice(0, 1) } });
  }

  // A method of a string that is not one of the plain text operations, or undefined.
  function method(node, name, receiver, locals) {
    if (name === 'toString' || name === 'valueOf' || name === 'toLocaleString') {
      if (node.arguments.length) fail(node, `${name} of a string takes no arguments`);
      return { type: 'text', ir: expression(receiver, locals).ir };
    }
    if (Object.hasOwn(HTML_METHODS, name)) return html(node, name, receiver, locals);
    if (name === 'toLocaleUpperCase' || name === 'toLocaleLowerCase') return localeCase(node, name, receiver, locals);
    return undefined;
  }

  function html(node, name, receiver, locals) {
    const [tag, attribute] = HTML_METHODS[name];
    if (node.arguments.length !== (attribute ? 1 : 0)) fail(node, `${name} takes ${attribute ? 'one argument' : 'no arguments'}`);
    const input = expression(receiver, locals);
    const concat = (...parts) => parts.reduce((left, right) => ({ kind: 'textconcat', left, right }));
    const held = tempName('html');
    const text = { kind: 'variable', name: held };
    if (!attribute) return { type: 'text', ir: concat(textLiteral(`<${tag}>`), input.ir, textLiteral(`</${tag}>`)) };
    const value = toText(expression(node.arguments[0], locals), node.arguments[0]);
    const quoted = plain('replaceall', value, [textLiteral('"'), textLiteral('&quot;')]);
    // The string is read before the attribute's argument runs.
    return { type: 'text', ir: bind(held, input.ir,
      concat(textLiteral(`<${tag} ${attribute}="`), quoted, textLiteral('">'), text, textLiteral(`</${tag}>`))) };
  }

  // As V8: the first locale's language (or the default locale's) chooses the mapping.
  function localeCase(node, name, receiver, locals) {
    const upper = name === 'toLocaleUpperCase';
    if (node.arguments.length > 1 || node.arguments.some(ts.isSpreadElement)) fail(node, name + ' takes at most a locale');
    const input = expression(receiver, locals);
    const mapped = (text, tag) => host('case.map', text, tag, bool(upper));
    const arg = node.arguments[0] && stripAssertions(node.arguments[0]);
    const byDefault = () => ({ type: 'text', ir: mapped(input.ir, host('locale.default')) });
    if (!arg || isUndefined(arg) && arg.kind !== ts.SyntaxKind.NullKeyword) return byDefault();
    const literal = item => ts.isStringLiteralLike(item);
    const requested = literal(arg) ? [arg.text]
      : ts.isArrayLiteralExpression(arg) && arg.elements.every(literal) ? arg.elements.map(item => item.text) : undefined;
    if (requested) {
      let locales;
      try {
        locales = Intl.getCanonicalLocales(requested);
      } catch {
        // An invalid tag throws its RangeError when the program runs.
      }
      if (locales) {
        if (!locales.length) return byDefault();
        const language = locales[0].split('-')[0];
        if (!TAILORED(upper).has(language)) return { type: 'text', ir: plain(upper ? 'upper' : 'lower', input.ir) };
        return { type: 'text', ir: mapped(input.ir, textLiteral(language)) };
      }
    }
    const locale = expression(node.arguments[0], locals);
    const held = tempName('cased');
    const tag = tempName('locale');
    const text = { kind: 'variable', name: held };
    // A variable is read where it is used: binding would copy a borrowed list.
    const direct = locale.ir.kind === 'variable' && locale.type !== 'optionaltext';
    const variable = direct ? locale.ir : { kind: 'variable', name: tag };
    const list = locale.type === 'array<text>';
    let value = locale.ir;
    if (locale.type === 'optionaltext') value = { kind: 'bytefallback', left: value, right: host('locale.default') };
    else if (locale.type !== 'text' && !list) fail(node.arguments[0], `${name} takes a locale string or an array of them`);
    const problem = () => host(list ? 'case.problems' : 'case.problem', variable);
    const thrown = { kind: 'expect', value: { kind: 'undefined', type: 'optionaltext', annotated: true },
      error: { kind: 'newerror', name: 'RangeError', message: problem() } };
    const chosen = { kind: 'conditional', test: { kind: 'binary', op: '===', left: problem(), right: textLiteral('') },
      yes: list ? host('case.mapList', text, variable, host('locale.default'), bool(upper)) : mapped(text, variable),
      no: thrown };
    return { type: 'text', ir: bind(held, input.ir, direct ? chosen : bind(tag, value, chosen)) };
  }

  return { method, withoutUndefinedTail };
}
