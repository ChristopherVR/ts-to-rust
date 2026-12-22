// Intl.NumberFormat, Number.prototype.toLocaleString and Intl.PluralRules (src/intl.mjs resolves
// each format with the compiler's ICU; native/src/host/intl.rs formats with it), compared with
// Node over special values and a deterministic random spread, and the forms that fail at conversion.
import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';
import { matchesNodeIn } from './support/host.mjs';

const VALUES = `/// <reference lib="es2023.intl" />
const SPECIAL = [0, -0, 1, -1, 2, 0.5, -0.5, 1.5, 2.5, -2.5, 0.125, 1.005, 999.995, 9.995, 0.045, 1e-7, 123.456, 1234.5678,
  -98765.4321, 999999.5, 1e21, 1.7976931348623157e308, 5e-324, 99.95, 999.95, 9999.5, 999950, 1e15, 1.5e20, 123456789.125,
  0.001, 21, 22, 101, 1000001, NaN, Infinity, -Infinity, 12345678901234567890, 0.1 + 0.2];

// Non-ASCII characters as \\u escapes, so both sides print them alike.
function ascii(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    out += code < 0x7f ? text.charAt(i) : '\\\\u' + code.toString(16).padStart(4, '0');
  }
  return out;
}

function values(): number[] {
  const out: number[] = [...SPECIAL];
  let seed = 987654321;
  for (let i = 0; i < 150; i++) {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    const r = seed / 2147483648;
    seed = (seed * 1103515245 + 12345) % 2147483648;
    const s = seed / 2147483648;
    out.push((r - 0.5) * 10 ** Math.round(s * 30 - 12), Math.round(r * 1e6) / 1000, Math.round((s - 0.5) * 1e4) / 8,
      -(Math.round(s * 1000) / 100 + 0.005), Math.round(r * 100) + 0.5);
  }
  return out;
}
`;

test('toLocaleString and Intl.NumberFormat format as Node.js formats', async t => {
  await compareStrings(t, VALUES + `
const percent = new Intl.NumberFormat('de-DE', { style: 'percent', maximumFractionDigits: 1 });
const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', currencySign: 'accounting' });

export function decimal(): string {
  return ascii(values().map(x => x.toLocaleString('en-US') + ' ' + x.toLocaleString('de-DE', { maximumFractionDigits: 2 })
    + ' ' + x.toLocaleString('en-IN') + ' ' + x.toLocaleString('fr-FR')).join('|'));
}

export function styles(): string {
  return ascii(values().map(x => percent.format(x) + ' ' + money.format(x)
    + ' ' + new Intl.NumberFormat('ja-JP', { style: 'currency', currency: 'JPY' }).format(x)
    + ' ' + x.toLocaleString('en-GB', { style: 'currency', currency: 'EUR', currencyDisplay: 'name' })
    + ' ' + x.toLocaleString('en', { style: 'unit', unit: 'kilometer-per-hour', unitDisplay: 'long' })
    + ' ' + x.toLocaleString('ru', { style: 'unit', unit: 'kilometer', unitDisplay: 'long', maximumFractionDigits: 1 })).join('|'));
}

export function compact(): string {
  return ascii(values().map(x => x.toLocaleString('en', { notation: 'compact' })
    + ' ' + Intl.NumberFormat('de', { notation: 'compact', compactDisplay: 'long' }).format(x)
    + ' ' + x.toLocaleString('ja', { notation: 'compact' })
    + ' ' + x.toLocaleString('en', { notation: 'compact', style: 'currency', currency: 'USD' })).join('|'));
}

export function digits(): string {
  return ascii(values().map(x => x.toLocaleString('en', { maximumSignificantDigits: 3 })
    + ' ' + x.toLocaleString('en', { minimumSignificantDigits: 3, maximumSignificantDigits: 5 })
    + ' ' + x.toLocaleString('en', { maximumSignificantDigits: 2, maximumFractionDigits: 1, roundingPriority: 'lessPrecision' })
    + ' ' + x.toLocaleString('en', { minimumFractionDigits: 2, maximumFractionDigits: 2, roundingIncrement: 25 })
    + ' ' + x.toLocaleString('en', { minimumFractionDigits: 2, trailingZeroDisplay: 'stripIfInteger' })
    + ' ' + x.toLocaleString('en', { minimumIntegerDigits: 4, useGrouping: false })
    + ' ' + x.toLocaleString('es', { useGrouping: 'always' })
    + ' ' + x.toLocaleString('ar-EG') + ' ' + x.toLocaleString('hi-IN-u-nu-deva')).join('|'));
}

export function signs(): string {
  const out: string[] = [];
  for (const x of values()) {
    for (const signDisplay of ['auto', 'always', 'exceptZero', 'negative', 'never'] as const) {
      out.push(x.toLocaleString('en', { signDisplay, maximumFractionDigits: 1 }));
    }
    for (const roundingMode of ['ceil', 'floor', 'expand', 'trunc', 'halfCeil', 'halfFloor', 'halfExpand', 'halfTrunc', 'halfEven'] as const) {
      out.push(x.toLocaleString('en', { roundingMode, maximumFractionDigits: 1 }));
    }
  }
  return ascii(out.join(' '));
}
`, ['decimal', 'styles', 'compact', 'digits', 'signs']);
});

test('locales and options chosen at run time', async t => {
  await compareStrings(t, `/// <reference lib="es2023.intl" />
function ascii(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    out += code < 0x7f ? text.charAt(i) : '\\\\u' + code.toString(16).padStart(4, '0');
  }
  return out;
}

type Options = { style: 'decimal' | 'percent'; maximumFractionDigits?: 0 | 2; useGrouping: boolean };

function show(x: number, locale: 'en-US' | 'de-DE' | 'zz-ZZ', fallback: 'fr-FR', options: Options): string {
  return x.toLocaleString([locale, fallback], options);
}

function digits(x: number, n: 1 | 25 | 101): string {
  try {
    return x.toLocaleString('en', { maximumFractionDigits: n });
  } catch (error) {
    return error instanceof RangeError ? 'RangeError: ' + error.message : 'other';
  }
}

export function chosen(): string {
  const out: string[] = [];
  for (const locale of ['en-US', 'de-DE', 'zz-ZZ'] as const) {
    for (const style of ['decimal', 'percent'] as const) {
      out.push(show(12345.678, locale, 'fr-FR', { style, useGrouping: true }), show(0.5, locale, 'fr-FR', { style, maximumFractionDigits: 2, useGrouping: false }));
    }
  }
  out.push(digits(1.23456, 1), digits(1.23456, 25), digits(1.23456, 101));
  return ascii(out.join('|'));
}

export function plural(): string {
  const cardinal = new Intl.PluralRules('en-US');
  const ordinal = new Intl.PluralRules('en-US', { type: 'ordinal' });
  const out: string[] = [];
  for (const n of [0, 1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 101, 111, 1.5, 1.0, -1]) {
    out.push(cardinal.select(n) + '/' + ordinal.select(n) + '/' + new Intl.PluralRules('ru').select(n)
      + '/' + new Intl.PluralRules('ar', { minimumFractionDigits: 1 }).select(n));
  }
  return out.join(' ');
}

function french(n: number, unit: Intl.RelativeTimeFormatUnit): string {
  return new Intl.RelativeTimeFormat('fr').format(n, unit);
}

export function relative(): string {
  const auto = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
  const out: string[] = [];
  const units = ['day', 'hours', 'quarter', 'second'] as const;
  for (const n of [-3, -2, -1.004, -1, -0.004, -0, 0, 0.5, 1, 1.0049, 1.006, 2, 1234.5678, -98765.4321, 0.0045]) {
    for (const unit of units) {
      out.push(auto.format(n, unit), new Intl.RelativeTimeFormat('de', { numeric: 'auto', style: 'short' }).format(n, unit),
        new Intl.RelativeTimeFormat('ru').format(n, unit));
    }
  }
  for (const unit of ['year', 'years', 'months', 'week', 'minute'] as const) out.push(french(-2.5, unit), french(1, unit));
  try {
    out.push(auto.format(NaN, 'day'));
  } catch (error) {
    out.push(error instanceof RangeError ? error.message : 'other');
  }
  return ascii(out.join('|'));
}

export function resolved(): string {
  const euro = new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' });
  const date = new Intl.DateTimeFormat('fr-CA', { timeZone: 'Asia/Kolkata', dateStyle: 'long' });
  return euro.resolvedOptions().locale + ' ' + euro.resolvedOptions().style + ' ' + euro.resolvedOptions().currency + ' '
    + euro.resolvedOptions().minimumFractionDigits + ' ' + euro.resolvedOptions().roundingMode + ' '
    + new Intl.PluralRules('ar').resolvedOptions().pluralCategories.join(',') + ' ' + date.resolvedOptions().calendar + ' '
    + date.resolvedOptions().timeZone + ' ' + date.resolvedOptions().dateStyle;
}

`, ['chosen', 'plural', 'relative', 'resolved']);
});

test('without a locale numbers use the default locale', async t => {
  await matchesNodeIn(t, `
export function defaults(): string {
  return (1234567.891).toLocaleString() + ' ' + new Intl.NumberFormat().format(-0.5) + ' '
    + (5).toLocaleString(undefined, { style: 'percent' }) + ' ' + new Intl.PluralRules().select(1);
}`, [{ LANG: 'en_US.UTF-8', LC_ALL: undefined, LC_MESSAGES: undefined }]);
});

test('scientific and engineering notation match Node.js', async t => {
  await compareStrings(t, VALUES + `
const sci = new Intl.NumberFormat('en', { notation: 'scientific' });
type Notation = 'scientific' | 'engineering';

function show(parts: Intl.NumberFormatPart[]): string {
  return parts.map(p => p.type + '=' + p.value).join(',');
}

export function formatted(): string {
  return ascii(values().map(x => sci.format(x) + ' ' + x.toLocaleString('de', { notation: 'engineering', maximumSignificantDigits: 3 })
    + ' ' + new Intl.NumberFormat('ar-EG', { notation: 'scientific' }).format(x)
    + ' ' + x.toLocaleString('sv', { notation: 'scientific', style: 'percent', signDisplay: 'always' })
    + ' ' + x.toLocaleString('en', { notation: 'engineering', style: 'unit', unit: 'kilometer', unitDisplay: 'long' })).join('|'));
}

export function parts(): string {
  return ascii(SPECIAL.map(x => show(sci.formatToParts(x)) + ' ' + show(new Intl.NumberFormat('fa', { notation: 'engineering' }).formatToParts(x))).join('|'));
}

export function chosen(): string {
  const out: string[] = [];
  for (const notation of ['scientific', 'engineering', 'standard', 'compact'] as const) {
    out.push(new Intl.NumberFormat('en', { notation }).format(123456.789));
  }
  const held: Intl.NumberFormat[] = (['scientific', 'engineering'] as Notation[]).map(notation => new Intl.NumberFormat('en-US', { notation }));
  for (const format of held) out.push(format.formatRange(1234, 5678), format.format(0.000123));
  return out.join('|');
}
`, ['formatted', 'parts', 'chosen']);
});

test('strings and bigints format exactly as in Node.js', async t => {
  await compareStrings(t, VALUES + `
const TEXTS = ['0', '-0', '1.005', '123456789012345678901234567890.123456789', '0.000000000000000000000001', '1e21', '-1e-7',
  '0x1F', '0b101', '0o17', '  42  ', '', '.5', '5.', '+5', 'abc', 'Infinity', '-Infinity', '1e400', '-1e-400', '1_000',
  '\\u00a0 7 \\ufeff', '0x', '-0x10', '1e', '9.995', '2.5', '999999.5', '0x' + 'f'.repeat(300), '1e-2000', '00012'];
const BIGS = [0n, -1n, 7n, 10n ** 30n + 1n, -(2n ** 70n), 999999999999999999999n, 1500000n];
const money = new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' });
const compact = new Intl.NumberFormat('en', { notation: 'compact', compactDisplay: 'long' });

function show(parts: Intl.NumberFormatPart[]): string {
  return parts.map(p => p.type + '=' + p.value).join(',');
}

export function texts(): string {
  return ascii(TEXTS.map(s => money.format(s as Intl.StringNumericLiteral) + ' ' + compact.format(s as Intl.StringNumericLiteral)
    + ' ' + new Intl.NumberFormat('en', { maximumFractionDigits: 2, roundingMode: 'halfEven' }).format(s as Intl.StringNumericLiteral)
    + ' ' + show(new Intl.NumberFormat('en-IN', { maximumSignificantDigits: 21 }).formatToParts(s as Intl.StringNumericLiteral))).join('|'));
}

export function bigints(): string {
  return ascii(BIGS.map(b => money.format(b) + ' ' + compact.format(b) + ' ' + b.toLocaleString('en-US') + ' ' + b.toLocaleString('fr', { notation: 'scientific' })
    + ' ' + show(new Intl.NumberFormat('en').formatToParts(b))).join('|'));
}
`, ['texts', 'bigints']);
});

test('patterns that spell their number out format as in Node.js', async t => {
  await compareStrings(t, VALUES + `
const VALUES = [0, -0.1, 0.1, 1, -1, 1.2, 2, 1000, 1001, 1200, 2000, 1000000, 2000000, 1e9];
export function compact(): string {
  return ascii(VALUES.map(x => x.toLocaleString('fr', { notation: 'compact', compactDisplay: 'long' }) + ';'
    + x.toLocaleString('it', { notation: 'compact', compactDisplay: 'long' })).join('|'));
}
export function relative(): string {
  const arabic = new Intl.RelativeTimeFormat('ar');
  const hebrew = new Intl.RelativeTimeFormat('he');
  return ascii(VALUES.map(x => [arabic.format(x, 'year'), arabic.format(-x, 'second'), hebrew.format(x, 'second'),
    hebrew.format(-x, 'day')].join(';')).join('|'));
}
export function units(): string {
  const days = new Intl.NumberFormat('ar', { style: 'unit', unit: 'day', unitDisplay: 'long' });
  return ascii(VALUES.map(x => days.format(x)).join(';'));
}
`, ['compact', 'relative', 'units']);
});

test('number formats that cannot be exact fail at conversion', async t => {
  await rejects(t, [
    ['scientific plural name', "export function f(x: number): string { return x.toLocaleString('fr', { notation: 'scientific', style: 'currency', currency: 'EUR', currencyDisplay: 'name' }); }\n",
      /the text around the number varies within a plural form/u],
    ['invalid literal', "export function f(x: number): string { return x.toLocaleString('en', { maximumFractionDigits: 101 }); }\n",
      /Invalid Number locale formatting options: maximumFractionDigits value is out of range/u],
  ]);
});
