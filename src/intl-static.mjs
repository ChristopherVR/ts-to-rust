// `Intl.supportedValuesOf`, `Intl.getCanonicalLocales` and `supportedLocalesOf` of literal
// arguments: lists from the compiler's ICU, which compiled formats are resolved with too.

const CONSTRUCTORS = ['Collator', 'DateTimeFormat', 'DisplayNames', 'DurationFormat', 'ListFormat',
  'NumberFormat', 'PluralRules', 'RelativeTimeFormat', 'Segmenter'];

export function createIntlStatic({ ts, builtin, stripAssertions, textLiteral, arrayType, fail }) {
  const isIntl = node => ts.isIdentifier(node) && node.text === 'Intl' && builtin(node);

  // The name of the function called, or undefined for another call.
  function calledName(target) {
    if (!ts.isPropertyAccessExpression(target) || target.questionDotToken) return undefined;
    const name = target.name.text;
    if (isIntl(target.expression)) return ['supportedValuesOf', 'getCanonicalLocales'].includes(name) ? name : undefined;
    const owner = target.expression;
    return name === 'supportedLocalesOf' && ts.isPropertyAccessExpression(owner) && isIntl(owner.expression)
      && CONSTRUCTORS.includes(owner.name.text) ? name : undefined;
  }

  function literal(node) {
    const value = stripAssertions(node);
    if (ts.isStringLiteralLike(value)) return value.text;
    if (ts.isArrayLiteralExpression(value) && value.elements.every(element => ts.isStringLiteralLike(stripAssertions(element)))) {
      return value.elements.map(element => stripAssertions(element).text);
    }
    return fail(node, 'Intl lists take literal strings');
  }

  return function call(node) {
    const target = node.expression;
    const name = calledName(target);
    if (!name) return undefined;
    if (node.arguments.length > 1) fail(node, `Intl ${name} takes one literal argument here`);
    const args = node.arguments.map(literal);
    let values;
    try {
      values = name === 'supportedLocalesOf' ? Intl[target.expression.name.text].supportedLocalesOf(...args)
        : Intl[name](...args);
    } catch (error) {
      fail(node, `Invalid Intl ${name}: ${error.message}`);
    }
    const type = arrayType('text');
    return { type, ir: { kind: 'arrayliteral', type, items: values.map(textLiteral) } };
  };
}
