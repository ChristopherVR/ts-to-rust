// `Intl.supportedValuesOf`, `Intl.getCanonicalLocales` and `supportedLocalesOf`: of literal
// arguments, lists from the compiler's ICU, which compiled formats are resolved with too; of
// keys and locales chosen at run time, `runtime` compiles them (src/intl-runtime.mjs).

const CONSTRUCTORS = ['Collator', 'DateTimeFormat', 'DisplayNames', 'DurationFormat', 'ListFormat',
  'NumberFormat', 'PluralRules', 'RelativeTimeFormat', 'Segmenter'];

export function createIntlStatic({ ts, builtin, stripAssertions, textLiteral, arrayType, fail, runtime }) {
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

  const literalArgument = node => {
    const value = stripAssertions(node);
    return ts.isStringLiteralLike(value)
      || ts.isArrayLiteralExpression(value) && value.elements.every(element => ts.isStringLiteralLike(stripAssertions(element)));
  };

  return function call(node, locals) {
    const target = node.expression;
    const name = calledName(target);
    if (!name) return undefined;
    if (node.arguments.length > 1) fail(node, `Intl ${name} takes one literal argument here`);
    if (node.arguments[0] && !literalArgument(node.arguments[0])) {
      return runtime(node, name, name === 'supportedLocalesOf' ? target.expression.name.text : undefined, node.arguments[0], locals);
    }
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
