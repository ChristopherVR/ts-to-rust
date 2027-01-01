// Intl locales chosen when the program runs (docs/language/numbers.md#locales-known-only-at-run-time).
//
// A call whose locales are not all known at conversion (a `string`, an array of strings, or no
// locale at all) is compiled for every locale the compiler's Node.js has: each available locale's
// format is resolved as a literal locale's is, the distinct formats become the arms of a binary
// choice on a number, and the program finds that number at run time by canonicalizing and looking
// up its locales as V8 does (native/src/host/locale_tags.rs) in a table of `tag=number`.

import { availableLocales } from './intl-locales.mjs';
import { IntlUnsupported, PLURAL_PROBES } from './intl.mjs';
import { dataStore } from './package-store.mjs';

// The `u` keys that change a constructor's formats, in the order of a tag, and the values a
// table holds entries for besides the locale's own (also each calendar a locale prefers, and
// the values the program's string literals name). Another value stops the program.
const KEYS = {
  NumberFormat: { nu: ['latn', 'arab', 'arabext'] },
  RelativeTimeFormat: { nu: ['latn', 'arab', 'arabext'] },
  DateTimeFormat: { ca: ['gregory'], hc: [], nu: ['latn', 'arab', 'arabext'] },
};

// A collator's extensions: every collation the locale accepts (Node.js ignores another), with
// or without `kf` and `kn`, in the order of a canonical tag (`kn` alone is true).
const COLLATOR_KEYS = 'co kf kn';
function collatorVariants(tag, caseFirst) {
  const accepted = Intl.supportedValuesOf('collation').filter(co =>
    new Intl.Collator(`${tag}-u-co-${co}`).resolvedOptions().collation === co);
  const variants = [];
  const cases = ['upper', 'lower', 'false'].filter(value => value !== caseFirst);
  for (const co of ['', ...accepted]) for (const kf of ['', ...cases]) for (const kn of [false, true]) {
    const extension = [co && `co-${co}`, kf && `kf-${kf}`, kn && 'kn'].filter(Boolean).join('-');
    if (extension) variants.push(extension);
  }
  return variants;
}

// The values of a constructor's keys that are a locale's defaults.
function defaultsOf(kind, tag, keys) {
  const resolved = new Intl[kind](tag, kind === 'DateTimeFormat' ? { hour: 'numeric' } : undefined).resolvedOptions();
  const values = { ca: kind === 'DateTimeFormat' ? new Intl[kind](tag).resolvedOptions().calendar : undefined,
    hc: resolved.hourCycle, nu: resolved.numberingSystem };
  return Object.fromEntries(Object.keys(keys).map(key => [key, values[key]]));
}

// The `-u-` extensions a table has entries for: every value of one key, and a calendar with the
// Latin digits (or a numbering system the program names).
function variantsOf(tag, keys, defaults, named) {
  const values = Object.keys(keys).map(key => {
    const preferred = key === 'ca' ? new Intl.Locale(tag).getCalendars?.() ?? new Intl.Locale(tag).calendars : [];
    // (The lunar calendars are derived where a locale prefers them: elsewhere ICU can end the
    // Node.js process on the dates a format is checked on.)
    const wanted = [...named.get(key) ?? []].filter(value => key !== 'ca' || !['chinese', 'dangi'].includes(value));
    const list = [...new Set([...keys[key], ...preferred, ...wanted])].filter(value => value !== defaults[key]);
    // (Node.js 24 ends with a fatal error formatting the parts of another calendar's date in
    // Burmese.)
    return [key, key === 'ca' && new Intl.Locale(tag).language === 'my' ? [] : list];
  });
  const variants = values.flatMap(([key, list]) => list.map(value => `${key}-${value}`));
  const calendars = values.find(([key]) => key === 'ca')?.[1] ?? [];
  const numbering = values.find(([key]) => key === 'nu')?.[1] ?? [];
  for (const ca of calendars) {
    for (const nu of numbering) if (nu === 'latn' || named.get('nu')?.has(nu)) variants.push(`ca-${ca}-nu-${nu}`);
  }
  return variants;
}

// What a locale's format is derived from. Locales that agree on it have the same compiled format,
// which is derived once.
const pluralCache = new Map();
function pluralSignature(tag) {
  if (!pluralCache.has(tag)) {
    const selectors = [0, 1, 2, 3].map(digits => new Intl.PluralRules(tag, { minimumFractionDigits: digits, maximumFractionDigits: digits }));
    const ordinal = new Intl.PluralRules(tag, { type: 'ordinal' });
    pluralCache.set(tag, PLURAL_PROBES.map(([value, digits]) => selectors[digits].select(value)[0]).join('')
      + Array.from({ length: 120 }, (_, n) => ordinal.select(n)[0]).join(''));
  }
  return pluralCache.get(tag);
}
// Values that show each affix a format can have: every plural form's small numbers, the
// grouping thresholds, and for compact notation each magnitude.
const PLAIN = [0, 1, 2, 3, 5, 11, 21, 101, 1000, 10000, 100000, 1234567.891, 1e6, 2e6, 1e21, 0.5, 1.5, 0.000123, NaN, Infinity];
const COMPACT = [...PLAIN, ...Array.from({ length: 18 }, (_, k) => [1, 1.5, 2, 3, 11, 21].map(n => n * 10 ** k)).flat()];
function numberSignature(tag, options) {
  const format = new Intl.NumberFormat(tag, options);
  const { locale, ...resolved } = format.resolvedOptions();
  const samples = resolved.notation === 'compact' ? COMPACT : PLAIN;
  return [JSON.stringify([resolved, format.formatToParts(-1234567.891), format.formatToParts(-0), format.formatToParts(1)]),
    ...samples.map(value => format.format(value)), ...samples.map(value => format.format(-value)), pluralSignature(tag)].join('\u0001');
}
// The same for relative times, in each unit (of a value's spec) or the one asked for.
const UNITS = ['year', 'quarter', 'month', 'week', 'day', 'hour', 'minute', 'second'];
const OFFSETS = [...PLAIN, ...[1, 2, 5, 1000, 1234567.891].map(value => -value), -0, -0.995, -1.005, 1.004, 4, 6, 7, 12, 22, 23, 100, 111];
function relativeSignature(tag, options) {
  const { __unit: unit, ...rest } = options ?? {};
  const format = new Intl.RelativeTimeFormat(tag, rest);
  const { locale, ...resolved } = format.resolvedOptions();
  return [JSON.stringify([resolved, format.formatToParts(-1234.5, 'day')]),
    ...(unit ? [unit] : UNITS).flatMap(unit => OFFSETS.filter(Number.isFinite).map(value => format.format(value, unit))),
    pluralSignature(tag)].join('\u0001');
}
// Times covering every month, weekday, hour and era a date format names.
const DATES = (() => {
  const times = [0, Date.UTC(-1, 0), -62167219200000, -8.64e15, 8.64e15, Date.UTC(2024, 8, 3, 3, 4, 5, 678), Date.UTC(1583, 0, 1),
    Date.UTC(1582, 9, 1), Date.UTC(1868, 9, 1), Date.UTC(1912, 0, 1), Date.UTC(1925, 11, 31), Date.UTC(1989, 0, 8), Date.UTC(2019, 4, 1)];
  for (let month = 0; month < 14; month++) times.push(Date.UTC(2023, month, 3, 5, 6, 7), Date.UTC(2024, month, 28, 17, 45, 9));
  for (let day = 1; day <= 8; day++) times.push(Date.UTC(2024, 8, day, 12, 30));
  for (let hour = 0; hour < 24; hour++) {
    for (const [minute, second] of [[0, 0], [0, 1], [1, 0], [1, 1]]) times.push(Date.UTC(2024, 8, 3, hour, minute, second));
  }
  return times;
})();
export function createIntlRuntime({ ts, checker, expression, fail, stripAssertions, isUndefined, numberIr, arrayOf, optionalOf,
  sourceFiles }) {
  // The `u` values the program's string literals name (`'ja-JP-u-ca-japanese'`).
  let namedValues;
  function named() {
    if (namedValues) return namedValues;
    namedValues = new Map();
    const visit = node => {
      if (ts.isStringLiteralLike(node)) {
        const extension = /-u-([a-z0-9-]+)/iu.exec(node.text)?.[1].toLowerCase().split('-x-')[0];
        if (extension) {
          const parts = extension.split('-');
          for (let at = 0; at < parts.length; at++) {
            const key = parts[at];
            if (key.length !== 2) continue;
            const value = [];
            while (parts[at + 1]?.length > 2) value.push(parts[++at]);
            if (!namedValues.has(key)) namedValues.set(key, new Set());
            const text = value.join('-');
            const values = key === 'hc' ? ['h11', 'h12', 'h23', 'h24'] : Intl.supportedValuesOf(key === 'ca' ? 'calendar' : 'numberingSystem');
            if (values.includes(text)) namedValues.get(key).add(text);
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    for (const file of sourceFiles()) visit(file);
    return namedValues;
  }
  // The program's locale tables (`__tsr_host_locale_tables` in generated code), and the texts
  // that differ between the arms of one choice: a column gives each arm's string.
  const tables = [];
  const strings = [];
  const columns = [];
  const interned = new Map();
  const intern = text => {
    if (!interned.has(text)) interned.set(text, strings.push(text) - 1);
    return interned.get(text);
  };
  let count = 0;
  const literal = text => ({ kind: 'textliteral', units: Array.from({ length: text.length }, (_, i) => text.charCodeAt(i)) });
  const host = (op, ...args) => ({ kind: 'host', op, args });
  const list = items => ({ kind: 'arrayliteral', type: arrayOf('text'), items });
  const stripped = node => node && stripAssertions(node);
  const isAbsent = arg => !arg || isUndefined(arg) && arg.kind !== ts.SyntaxKind.NullKeyword
    || ts.isArrayLiteralExpression(arg) && !arg.elements.length;

  // Whether a locales argument names a locale only the running program knows.
  // Formats derived while compiling for every locale, by what they are derived from.
  const derived = new Map();
  let deriving = false;
  // `derive()`, the format of `kind` for the locale `tag` with `options` (`flags` are what else
  // the derivation depends on): while every locale is compiled, once for each distinct output.
  function shared(kind, tag, options, flags, derive) {
    if (!deriving) return derive();
    let key;
    try {
      const signature = kind === 'NumberFormat' ? numberSignature(tag, options)
        : kind === 'RelativeTimeFormat' ? relativeSignature(tag, options) : undefined;
      if (signature !== undefined) key = kind + JSON.stringify(flags) + signature;
    } catch {
      // The derivation reports what is wrong with the options.
    }
    if (key === undefined) return derive();
    const copy = once(key, derive);
    // The resolved options name the locale asked for.
    if (copy.resolved) copy.resolved = new Intl[kind](tag, options && Object.fromEntries(Object.entries(options).filter(([name]) => name !== '__unit'))).resolvedOptions();
    return copy;
  }

  // The same for a date format (`format` is ICU's). A calendar other than the Gregorian, a zone
  // name and a range depend on more of the locale's data than these samples show.
  function sharedDate(format, resolved, options, flags, derive) {
    if (!deriving || resolved.calendar !== 'gregory' || options.timeZoneName !== undefined || flags[2]) return derive();
    const { locale, ...rest } = resolved;
    const key = 'DateTimeFormat' + JSON.stringify([flags, rest, DATES.map(time => format.formatToParts(time))]);
    return once(key, derive);
  }

  function once(key, derive) {
    if (!derived.has(key)) {
      try {
        derived.set(key, { value: derive() });
      } catch (error) {
        derived.set(key, { error });
      }
    }
    const { value, error } = derived.get(key);
    if (error) throw error;
    return structuredClone(value);
  }

  function isRuntime(argument) {
    const arg = stripped(argument);
    if (isAbsent(arg)) return false;
    const finite = item => {
      if (ts.isStringLiteralLike(item)) return true;
      const type = checker.getTypeAtLocation(item);
      return (type.isUnion() ? type.types : [type]).every(t => t.isStringLiteral());
    };
    const items = ts.isArrayLiteralExpression(arg) ? arg.elements.map(stripped) : [arg];
    return !items.every(item => !ts.isSpreadElement(item) && !ts.isOmittedExpression(item) && finite(item));
  }

  // The requested list of a locales argument (empty for none), evaluated when it is bound.
  function requested(node, argument, locals) {
    const arg = stripped(argument);
    if (isAbsent(arg)) return list([]);
    const bad = at => fail(at, 'locales chosen at run time are a string, an array of strings or undefined');
    if (ts.isArrayLiteralExpression(arg)) {
      return list(arg.elements.map(element => {
        const item = stripped(element);
        if (ts.isSpreadElement(item) || ts.isOmittedExpression(item)) bad(item);
        const value = expression(item, locals);
        if (value.type !== 'text') bad(item);
        return value.ir;
      }));
    }
    const value = expression(arg, locals);
    if (value.type === 'text') return list([value.ir]);
    // (The program's array is copied: the list is a value of its own.)
    if (value.type === arrayOf('text')) return host('intl.copiedTexts', value.ir);
    // `string | string[]`, the type of `Intl.LocalesArgument` parameters.
    const either = `union<text;${arrayOf('text')}>`;
    const fresh = () => '__tsr_locales' + count++;
    const listed = held => {
      const get = type => ({ kind: 'union', op: 'get', value: held, type });
      return { kind: 'conditional', test: { kind: 'union', op: 'is', value: held, type: 'text' }, yes: list([get('text')]),
        no: get(arrayOf('text')) };
    };
    const name = fresh();
    const variable = { kind: 'variable', name };
    if (value.type === either) return { kind: 'bind', name, value: value.ir, then: listed(variable) };
    const unwrapped = { kind: 'unwrap', value: variable };
    const inner = value.type === optionalOf('text') ? list([unwrapped])
      : value.type === optionalOf(arrayOf('text')) ? unwrapped
        : value.type === optionalOf(either) ? (held => ({ kind: 'bind', name: held, value: unwrapped,
          then: listed({ kind: 'variable', name: held }) }))(fresh()) : bad(arg);
    return { kind: 'bind', name, value: value.ir,
      then: { kind: 'conditional', test: { kind: 'isundefined', value: variable, negate: false }, yes: list([]), no: inner } };
  }

  // The format of the first available requested locale. `leaf(tag)` is a literal locale's IR;
  // `result` is what it gives: 'text', 'texts', 'number' or 'formatter' (an Intl.DateTimeFormat).
  // `requested` names the variable holding the list.
  function select({ node, kind, requested: name, leaf, result }) {
    const locales = { kind: 'variable', name };
    const arms = [];
    const byText = new Map();
    const entries = [];
    let failure;
    let succeeded = false;
    const stop = message => ({ kind: 'host', op: { text: 'intl.localeStop', texts: 'intl.localeStopList', number: 'intl.localeStopNumber',
      formatter: 'intl.unsupportedDateFormat' }[result], args: [literal(message)] });
    const arm = tag => {
      let ir;
      try {
        ir = leaf(tag);
        succeeded = true;
      } catch (error) {
        // A locale the formatter cannot be compiled for stops the program that asks for it; a
        // failure for US English fails the conversion.
        if (tag === 'en-US' || tag === 'en') throw error;
        failure ??= error;
        // (A collator's reasons are few: one arm serves every locale with each.)
        ir = stop(kind === 'Collator' ? 'this Intl.Collator is not supported: ' + error.message.split(`for ${tag}: `).pop()
          : `formatting for the locale ${tag} is not supported`);
      }
      const text = JSON.stringify(ir);
      if (!byText.has(text)) {
        byText.set(text, arms.length);
        arms.push(ir);
      }
      return byText.get(text);
    };
    const tags = availableLocales(kind);
    deriving = true;
    const keys = KEYS[kind] ?? {};
    for (const tag of tags) {
      const own = arm(tag);
      if (kind === 'Collator' && !tag.includes('-u-')) {
        // (Danish and Maltese sort upper case first by default.)
        const { caseFirst } = new Intl.Collator(tag).resolvedOptions();
        entries.push([tag, own, `.${caseFirst}.false`]);
        for (const variant of collatorVariants(tag, caseFirst)) entries.push([`${tag}-u-${variant}`, arm(`${tag}-u-${variant}`)]);
        continue;
      }
      if (tag.includes('-u-') || !Object.keys(keys).length) {
        entries.push([tag, own]);
        continue;
      }
      const defaults = defaultsOf(kind, tag, keys);
      entries.push([tag, own, Object.values(defaults).join('.')]);
      for (const variant of variantsOf(tag, keys, defaults, named())) {
        const extended = `${tag}-u-${variant}`;
        // (A value the locale's data ignores formats as the locale alone.)
        entries.push([extended, new Intl[kind](extended).resolvedOptions().locale === extended ? arm(extended) : own]);
      }
    }
    deriving = false;
    keepCurrencyTables();
    if (!succeeded) throw failure;
    // Arms that differ only in their texts (compiled formats) are one arm that reads its texts
    // from columns; a binary choice remains over the arms of different shapes.
    const textOf = ir => {
      const text = String.fromCharCode(...ir.units);
      return text.isWellFormed() ? text : undefined;
    };
    // (Arms of collators and segmenters differ in the numbers of their specs, not in texts.)
    const spec = node => (kind === 'Collator' || kind === 'Segmenter') && node?.kind === 'literal' && node.type === 'f64';
    const skeleton = ir => JSON.stringify(ir, (key, value) => value?.kind === 'textliteral' && textOf(value) !== undefined ? '"text"'
      : spec(value) ? '"spec"' : value);
    const shapes = new Map();
    arms.forEach((ir, arm) => {
      const shape = skeleton(ir);
      if (!shapes.has(shape)) shapes.set(shape, []);
      shapes.get(shape).push(arm);
    });
    const order = [...shapes.values()].flat();
    const numbers = new Map(order.map((arm, number) => [arm, number]));
    for (const entry of entries) entry[1] = numbers.get(entry[1]);
    const index = '__tsr_locale_arm' + count++;
    const chosen = { kind: 'variable', name: index };
    const merged = [...shapes.values()].map(group => {
      const members = group.map(arm => arms[arm]);
      const from = numbers.get(group[0]);
      const columnOf = new Map();
      const merge = nodes => {
        const [first] = nodes;
        const text = JSON.stringify(first);
        if (nodes.every(node => JSON.stringify(node) === text)) return first;
        if (first.kind === 'textliteral' || spec(first)) {
          const column = Array(order.length).fill(0);
          nodes.forEach((node, at) => { column[from + at] = spec(node) ? Number(node.value) : intern(textOf(node)); });
          const key = first.kind + column.join();
          if (!columnOf.has(key)) columnOf.set(key, columns.push(column) - 1);
          return host(spec(first) ? 'intl.armNumber' : 'intl.armText', chosen, numberIr('f64', String(columnOf.get(key))));
        }
        if (Array.isArray(first)) return first.map((_, i) => merge(nodes.map(node => node[i])));
        return Object.fromEntries(Object.keys(first).map(key => [key, merge(nodes.map(node => node[key]))]));
      };
      return { from, ir: merge(members) };
    });
    const header = kind === 'Collator' ? COLLATOR_KEYS : Object.keys(keys).join(' ');
    const text = header + '|' + entries.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([tag, arm, defaults]) => `${tag}=${arm}${defaults ? '~' + defaults : ''}`).join(';');
    let table = tables.indexOf(text);
    if (table < 0) table = tables.push(text) - 1;
    // A binary choice over the shapes.
    const choose = (from, to) => to - from === 1 ? merged[from].ir : (middle => ({ kind: 'conditional',
      test: { kind: 'binary', op: '<', left: chosen, right: numberIr('f64', String(merged[middle].from)) },
      yes: choose(from, middle), no: choose(middle, to) }))((from + to) >> 1);
    const resolve = { kind: 'bind', name: index, value: host('intl.resolveLocale', locales, numberIr('f64', String(table))),
      then: choose(0, merged.length) };
    // A tag that is not well formed throws before any locale is chosen.
    const problem = '__tsr_locale_problem' + count++;
    const message = { kind: 'variable', name: problem };
    const type = result === 'formatter' ? 'host<datetimeformat>' : result === 'texts' ? arrayOf('text') : result === 'number' ? 'f64' : 'text';
    const thrown = { kind: 'expect', value: { kind: 'undefined', type: optionalOf(type), annotated: true },
      error: { kind: 'newerror', name: 'RangeError', message: { kind: 'unwrap', value: message } } };
    return { kind: 'bind', name: problem, value: host('intl.localeProblem', locales),
      then: { kind: 'conditional', test: { kind: 'isundefined', value: message, negate: false }, yes: resolve, no: thrown } };
  }

  // --- Digit options known only at run time -------------------------------------------------------

  const DIGITS = ['minimumIntegerDigits', 'minimumFractionDigits', 'maximumFractionDigits', 'minimumSignificantDigits',
    'maximumSignificantDigits'];
  class RuntimeDigits {
    constructor(ir) {
      this.ir = ir;
    }
  }
  // The field of a number option whose type is any number (`digits: number`), or undefined:
  // `present` are its types besides undefined, `arg` its value.
  function digitOption(key, present, arg, optional, bind) {
    if (!DIGITS.includes(key) || !present.length || present.every(type => type.isNumberLiteral())) return undefined;
    if (arg.type !== (optional ? 'optionalnumber' : 'f64')) return undefined;
    const name = '__tsr_locale_digits' + count++;
    bind(name, arg.ir);
    const variable = { kind: 'variable', name };
    return { key, name, choices: [new RuntimeDigits(optional ? variable : { kind: 'some', value: variable })] };
  }

  // A NumberFormat whose `options` hold digit options known only at run time: the spec is
  // compiled without digit options, and the program applies all of them to it as ECMA-402
  // does. `compile(options)` gives the spec's text; `spec` in the result is the changed spec's IR
  // and `problem` the RangeError message of values out of range (undefined: no such options).
  function withDigits(node, options, compile) {
    if (!DIGITS.some(key => options[key] instanceof RuntimeDigits)) return undefined;
    if (options.roundingIncrement !== undefined && options.roundingIncrement !== 1) {
      throw new IntlUnsupported('roundingIncrement needs literal digit options');
    }
    const rest = Object.fromEntries(Object.entries(options).filter(([key]) => !DIGITS.includes(key)));
    const text = compile(rest);
    const notation = rest.notation ?? 'standard';
    const currency = rest.style === 'currency' && notation === 'standard'
      ? new Intl.NumberFormat('en', { style: 'currency', currency: rest.currency }).resolvedOptions().minimumFractionDigits
      : undefined;
    const digits = DIGITS.map(key => options[key] instanceof RuntimeDigits ? options[key].ir
      : options[key] === undefined ? { kind: 'undefined', type: 'optionalnumber', annotated: true }
        : { kind: 'some', value: numberIr('f64', String(options[key])) });
    const settings = literal([rest.roundingPriority ?? 'auto', notation === 'compact' ? 'compact' : '',
      currency ?? 0, currency ?? (rest.style === 'percent' ? 0 : 3)].join(' '));
    return { spec: host('intl.withDigits', literal(text), ...digits, settings),
      problem: host('intl.digitsProblem', ...digits, settings) };
  }

  // --- Currency codes known only at run time ------------------------------------------------------

  class RuntimeCurrency {
    constructor(ir) {
      this.ir = ir;
    }
  }
  function currencyOption(key, present, arg, optional, bind) {
    if (key !== 'currency' || optional || arg.type !== 'text' || !present.length
        || present.every(type => type.isStringLiteral())) return undefined;
    const name = '__tsr_locale_currency' + count++;
    bind(name, arg.ir);
    return { key, name, choices: [new RuntimeCurrency({ kind: 'variable', name })] };
  }

  // The codes ICU formats otherwise than a code it does not know (`XQQ`), in this locale.
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  function knownCurrencies(tag, options) {
    const shown = code => {
      const format = new Intl.NumberFormat(tag, { ...options, currency: code });
      return [1, 1234.5].map(value => format.formatToParts(value).map(part => part.value).join('')).join('|');
    };
    const unknown = shown('XQQ');
    const codes = [];
    for (const a of letters) for (const b of letters) for (const c of letters) {
      const code = a + b + c;
      if (code !== 'XQQ' && shown(code) !== unknown.replaceAll('XQQ', code)) codes.push(code);
    }
    return codes;
  }

  // With a locale also known only at run time, a locale's currencies are a table: the specs of
  // the layouts its currencies use, with U+0011 where the symbol stands, and for each code that
  // does not show as itself in the first layout, its layout and symbol (see
  // native/src/host/intl.rs's `currency_table_spec`). Codes share a layout when the text of
  // some values is the same apart from the symbol, which covers digits and spacing.
  //
  // There are some 300 codes for each of 750 locales, so that making and using their formats is
  // most of the conversion: the tables are kept for the next run (`dataStore`), and a code's other
  // values are formatted only where the parts of its first one, or the characters at the ends of
  // its symbol (which decide the spacing), are new in the locale.
  let currencyCodes;
  const currencyTables = new Map();
  const edges = symbol => {
    const points = [...symbol];
    return [points[0] ?? '', points.at(-1) ?? ''].map(point => /^\p{L}$/u.test(point) ? 'letter' : point);
  };
  function keptTables(options) {
    const name = JSON.stringify(options);
    if (!currencyTables.has(name)) {
      const store = dataStore('currency ' + name);
      const { tables = {}, specs = [] } = store?.read() ?? {};
      currencyTables.set(name, { store, tables: new Map(Object.entries(tables)), specs: new Map(specs.map((spec, index) => [spec, index])), added: false });
    }
    return currencyTables.get(name);
  }
  function keepCurrencyTables() {
    for (const kept of currencyTables.values()) {
      if (kept.added) kept.store?.write({ tables: Object.fromEntries(kept.tables), specs: [...kept.specs.keys()] });
      kept.added = false;
    }
  }
  const currencyTemplates = new Map();
  const symbolOf = format => format.formatToParts(1).find(part => part.type === 'currency')?.value ?? '';
  const layoutOf = (format, symbol) => [-1234567.5, 1, NaN].map(value => format.format(value).split(symbol).join('\u0011')).join('\u0012');
  // The layouts of the codes ICU knows in the locale `tag`.
  function currencyLayouts(tag, options) {
    const kept = keptTables(options);
    if (kept.tables.has(tag)) return kept.tables.get(tag);
    const format = code => new Intl.NumberFormat(tag, { ...options, currency: code });
    const unknown = format('XQQ');
    const pattern = layoutOf(unknown, symbolOf(unknown));
    // Symbols are the locale's whatever digits it writes: a numbering system whose pattern is
    // the locale's own has the locale's layouts.
    const base = tag.replace(/-u-nu-[a-z0-9]+$/u, '');
    let layouts;
    if (base !== tag) {
      const plain = new Intl.NumberFormat(base, { ...options, currency: 'XQQ' });
      const digits = text => text.replace(/\p{Nd}/gu, '0');
      if (digits(layoutOf(plain, symbolOf(plain))) === digits(pattern)) layouts = { ...currencyLayouts(base, options), specs: undefined };
    }
    if (!layouts) {
      const byShape = new Map();
      const entries = [];
      const known = new Map();
      for (const code of ['XQQ', ...currencyCodes]) {
        const made = code === 'XQQ' ? unknown : format(code);
        const parts = made.formatToParts(-1234567.5);
        const symbol = parts.find(part => part.type === 'currency')?.value ?? '';
        const like = JSON.stringify([parts.map(part => part.type === 'currency' ? 0 : part.value), edges(symbol)]);
        if (!known.has(like)) known.set(like, layoutOf(made, symbol));
        const shape = known.get(like);
        if (!byShape.has(shape)) byShape.set(shape, { index: byShape.size, code, symbol });
        const layout = byShape.get(shape).index;
        if (code !== 'XQQ' && (layout || symbol !== code)) entries.push([code, layout, symbol].join('\u0014'));
      }
      layouts = { shapes: [...byShape.values()], entries: entries.join('\u0015') };
    }
    kept.tables.set(tag, layouts);
    kept.added = true;
    return layouts;
  }
  // The codes ICU has data for in any locale (those it names in English): every code with a
  // symbol or a number of digits of its own somewhere.
  function namedCurrencies() {
    const names = new Intl.DisplayNames('en', { type: 'currency', fallback: 'none' });
    const codes = new Set(Intl.supportedValuesOf('currency'));
    for (const a of letters) for (const b of letters) for (const c of letters) {
      if (names.of(a + b + c) !== undefined) codes.add(a + b + c);
    }
    codes.delete('XQQ');
    return [...codes].sort();
  }
  function currencyTable(tag, options, compile) {
    if (options.currencyDisplay === 'name' || options.notation === 'compact') {
      throw new IntlUnsupported('currency names and compact notation need a literal currency code or a literal locale');
    }
    currencyCodes ??= namedCurrencies();
    const rest = { ...options, currency: undefined };
    const layouts = currencyLayouts(tag, rest);
    const kept = keptTables(rest);
    if (layouts.specs) {
      const specs = [...kept.specs.keys()];
      return layouts.specs.map(index => specs[index]).join('\u0012') + '\u0013' + layouts.entries;
    }
    const templates = layouts.shapes.map(({ code, symbol }) => {
      // Locales whose formats differ only in the symbol have one template.
      const chosen = { ...options, currency: code };
      const key = JSON.stringify(rest) + numberSignature(tag, chosen).split(`"currency":"${code}"`).join('').split(symbol).join('\u0011');
      let text = currencyTemplates.get(key);
      if (text === undefined) {
        text = compile(chosen).split('currency\u0004' + symbol).join('currency\u0004\u0011');
        if (/currency\u0004(?!\u0011)/u.test(text)) throw new IntlUnsupported('this currency format needs a literal currency code or locale');
        currencyTemplates.set(key, text);
      }
      return text;
    });
    layouts.specs = templates.map(text => {
      if (!kept.specs.has(text)) kept.specs.set(text, kept.specs.size);
      return kept.specs.get(text);
    });
    kept.added = true;
    return templates.join('\u0012') + '\u0013' + layouts.entries;
  }

  // A currency NumberFormat of the locale `tag` whose code is known only at run time: the spec
  // of each currency ICU knows and one for the others, chosen by the program. `compile(options)`
  // gives a spec's text; `spec` in the result is the chosen spec's IR and `problem` the
  // RangeError message of a code that is not well formed.
  function withCurrency(node, tag, options, compile, typedCompile) {
    const currency = options.currency;
    if (!(currency instanceof RuntimeCurrency)) return undefined;
    if (Object.entries(options).some(([key, value]) => key !== 'currency' && typeof value === 'object')) {
      throw new IntlUnsupported('a currency code known only at run time needs literal digit options');
    }
    if (options.style !== 'currency') return { spec: literal(compile({ ...options, currency: undefined })), problem: currencyProblem(currency.ir) };
    if (typedCompile) {
      const table = literal(currencyTable(tag, options, typedCompile));
      return { spec: host('intl.currencyTableSpec', table, currency.ir), problem: currencyProblem(currency.ir) };
    }
    const codes = knownCurrencies(tag, options);
    const column = [...codes, 'XQQ'].map(code => intern(compile({ ...options, currency: code })));
    let number = columns.findIndex(other => other.join() === column.join());
    if (number < 0) number = columns.push(column) - 1;
    const chosen = host('intl.currencyIndex', currency.ir, literal(codes.join('')));
    return { spec: host('intl.currencySpec', host('intl.armText', chosen, numberIr('f64', String(number))), currency.ir),
      problem: currencyProblem(currency.ir) };
  }
  const currencyProblem = code => host('intl.currencyProblem', code);

  // `Intl.getCanonicalLocales(locales)`, `Intl[kind].supportedLocalesOf(locales)` or
  // `Intl.supportedValuesOf(key)` (`call`) of an argument known only at run time.
  function localeList(node, call, kind, argument, locals) {
    if (call === 'supportedValuesOf') return valuesList(node, argument, locals);
    const name = '__tsr_locales_listed' + count++;
    const locales = { kind: 'variable', name };
    const type = arrayOf('text');
    let listed;
    if (kind) {
      const available = availableLocales(kind).join(' ');
      let table = tables.indexOf('|' + available);
      if (table < 0) table = tables.push('|' + available) - 1;
      listed = host('intl.supportedLocales', locales, numberIr('f64', String(table)));
    } else listed = host('intl.canonicalLocales', locales);
    const message = { kind: 'variable', name: name + '_problem' };
    const thrown = { kind: 'expect', value: { kind: 'undefined', type: optionalOf(type), annotated: true },
      error: { kind: 'newerror', name: 'RangeError', message: { kind: 'unwrap', value: message } } };
    return { type, ir: { kind: 'bind', name, value: requested(node, argument, locals), then: { kind: 'bind', name: message.name,
      value: host('intl.localeProblem', locales), then: { kind: 'conditional',
        test: { kind: 'isundefined', value: message, negate: false }, yes: listed, no: thrown } } } };
  }

  function valuesList(node, argument, locals) {
    const key = expression(argument, locals);
    if (key.type !== 'text') fail(argument, 'Intl.supportedValuesOf takes a string key');
    const name = '__tsr_values_key' + count++;
    const variable = { kind: 'variable', name };
    const keys = ['calendar', 'collation', 'currency', 'numberingSystem', 'timeZone', 'unit'];
    const table = literal(keys.map(k => k + '=' + Intl.supportedValuesOf(k).join(',')).join('|'));
    const type = arrayOf('text');
    const message = { kind: 'variable', name: name + '_problem' };
    const thrown = { kind: 'expect', value: { kind: 'undefined', type: optionalOf(type), annotated: true },
      error: { kind: 'newerror', name: 'RangeError', message: { kind: 'unwrap', value: message } } };
    return { type, ir: { kind: 'bind', name, value: key.ir, then: { kind: 'bind', name: message.name,
      value: host('intl.keyProblem', variable, table), then: { kind: 'conditional',
        test: { kind: 'isundefined', value: message, negate: false }, yes: host('intl.supportedValues', variable, table), no: thrown } } } };
  }

  return { localeList, currencyOption, withCurrency, digitOption, withDigits, isRuntime, isAbsent: argument => isAbsent(stripped(argument)), requested, select, shared, sharedDate, tables, strings, columns };
}
