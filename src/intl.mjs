// Intl.NumberFormat, resolved at conversion with the compiler's ICU (docs/language/numbers.md#locale-formatting).
//
// `numberFormatSpec(locales, options)` asks ICU for everything a format depends on: the digits,
// separators and grouping, the rounding settings, the text around the number for each sign (and
// each plural form, when the text depends on it), and for compact notation the divisor and text of
// every magnitude. The spec is a string the run-time formatter (native/src/host/intl.rs) reads.
// `formatModel` is that formatter in JavaScript: every spec is checked against ICU's own output for
// several hundred values, and a format the model cannot reproduce fails at conversion.
//
// ICU rounds the shortest decimal that round-trips the double (as `String(n)` prints it), not the
// double's exact binary value: `(1.005).toLocaleString('en', { maximumFractionDigits: 2 })` is
// `1.01`, where `(1.005).toFixed(2)` is `1.00`.

import { COLLATION, GRAPHEME, SENTENCE, SENTENCE_TAILORING } from './icu-data.mjs';

export class IntlUnsupported extends Error {}

const unsupported = message => { throw new IntlUnsupported(message); };

// CLDR 48 cardinal and ordinal plural rules. A locale uses the first rule set that agrees with
// Intl.PluralRules on every probe (see `pluralRulesFor`); no locale-to-rule table is needed.
const CARDINAL_RULES = [
  '',
  'one: i = 1 and v = 0',
  'one: n = 1',
  'one: i = 0 or n = 1',
  'one: i = 0,1',
  'one: n = 0..1',
  'one: i = 1 and v = 0; many: e = 0 and i != 0 and i % 1000000 = 0 and v = 0 or e != 0..5',
  'one: n = 1; many: e = 0 and i != 0 and i % 1000000 = 0 and v = 0 or e != 0..5',
  'one: i = 0,1; many: e = 0 and i != 0 and i % 1000000 = 0 and v = 0 or e != 0..5',
  'one: i = 0..1; many: e = 0 and i != 0 and i % 1000000 = 0 and v = 0 or e != 0..5',
  'one: n = 1 or t != 0 and i = 0,1',
  'one: v = 0 and i % 10 = 1 and i % 100 != 11; few: v = 0 and i % 10 = 2..4 and i % 100 != 12..14; many: v = 0 and i % 10 = 0 or v = 0 and i % 10 = 5..9 or v = 0 and i % 100 = 11..14',
  'one: i = 1 and v = 0; few: v = 0 and i % 10 = 2..4 and i % 100 != 12..14; many: v = 0 and i != 1 and i % 10 = 0..1 or v = 0 and i % 10 = 5..9 or v = 0 and i % 100 = 12..14',
  'one: i = 1 and v = 0; few: i = 2..4 and v = 0; many: v != 0',
  'zero: n = 0; one: n = 1; two: n = 2; few: n % 100 = 3..10; many: n % 100 = 11..99',
  'one: i = 1 and v = 0 or i = 0 and v != 0; two: i = 2 and v = 0',
  'one: t = 0 and i % 10 = 1 and i % 100 != 11 or t % 10 = 1 and t % 100 != 11',
  'one: n % 10 = 1 and n % 100 != 11..19; few: n % 10 = 2..9 and n % 100 != 11..19; many: f != 0',
  'zero: n % 10 = 0 or n % 100 = 11..19 or v = 2 and f % 100 = 11..19; one: n % 10 = 1 and n % 100 != 11 or v = 2 and f % 10 = 1 and f % 100 != 11 or v != 2 and f % 10 = 1',
  'one: i = 1 and v = 0; few: v != 0 or n = 0 or n != 1 and n % 100 = 1..19',
  'one: v = 0 and i % 10 = 1 and i % 100 != 11 or f % 10 = 1 and f % 100 != 11; few: v = 0 and i % 10 = 2..4 and i % 100 != 12..14 or f % 10 = 2..4 and f % 100 != 12..14',
  'one: v = 0 and i % 100 = 1; two: v = 0 and i % 100 = 2; few: v = 0 and i % 100 = 3..4 or v != 0',
  'one: v = 0 and i = 1,2,3 or v = 0 and i % 10 != 4,6,9 or v != 0 and f % 10 != 4,6,9',
  'zero: n = 0; one: n = 1; two: n = 2; few: n = 3; many: n = 6',
  'one: n = 1; two: n = 2; few: n = 3..6; many: n = 7..10',
  'one: n % 10 = 1 and n % 100 != 11,71,91; two: n % 10 = 2 and n % 100 != 12,72,92; few: n % 10 = 3..4,9 and n % 100 != 10..19,70..79,90..99; many: n != 0 and n % 1000000 = 0',
  'one: n = 0,1 or i = 0 and f = 1',
  'one: i = 0,1 and n != 0',
  'one: n = 1; few: n = 0 or n % 100 = 2..10; many: n % 100 = 11..19',
  'one: n = 1,11; two: n = 2,12; few: n = 3..10,13..19',
  'one: v = 0 and i % 10 = 1 and i % 100 != 11; few: v = 0 and i % 10 = 2..4 and i % 100 != 12..14; many: v = 0 and i % 10 = 0 or v = 0 and i % 10 = 5..9 or v = 0 and i % 100 = 11..14; other: v != 0',
  'one: n % 10 = 1 and n % 100 != 11; two: n % 10 = 2 and n % 100 != 12; few: n % 10 = 3 and n % 100 != 13',
  'one: n = 1; two: n = 2; few: n = 3,4; many: n = 5,6',
  'one: n = 1,5,7,8,9,10; two: n = 2,3; few: n = 4; many: n = 6',
  'one: n = 1; many: n = 11,8,80,800',
  'one: n = 1; many: n = 11,8,80..89,800..899',
  'many: i % 10 = 6 or i % 10 = 9 or i % 10 = 0 and n != 0',
  'one: n = 1,5,7..9; two: n = 2,3; few: n = 4; many: n = 6',
  'one: n = 1; two: n = 2,3; few: n = 4; many: n = 6',
  'few: n % 10 = 3 and n % 100 != 13',
  'one: n = 1,3; two: n = 2; few: n = 4',
  'one: i % 10 = 1,2,5,7,8 or i % 100 = 20,50,70,80; few: i % 10 = 3,4 or i % 1000 = 100,200,300,400,500,600,700,800,900; many: i = 0 or i % 10 = 6 or i % 100 = 40,60,90',
  'one: n = 1',
  'one: n % 10 = 1 and n % 100 != 11; many: n % 10 = 8 and n % 100 != 18 or i % 10 = 6 or i % 10 = 9 or i % 10 = 0 and n != 0',
  'many: n % 10 = 6 or n % 10 = 9 or n % 10 = 0 and n != 0',
  'one: n % 10 = 1 and n % 100 != 11',
  'few: n % 10 = 2,3 and n % 100 != 12,13',
  'one: n % 10 = 1,2,5,7,8 or n % 100 = 20,50,70,80; few: n % 10 = 3,4 or n % 1000 = 100,200,300,400,500,600,700,800,900; many: n = 0 or n % 10 = 6 or n % 100 = 40,60,90',
  'zero: n = 0,7,8,9; one: n = 1; two: n = 2; few: n = 3,4; many: n = 5,6',
  'one: n = 1..4',
  'many: n = 11,8,80,800',
  'one: n % 10 = 2..9 and n % 100 != 11..19',
  'one: v = 0 and i % 10 = 1 and i % 100 != 11 or f % 10 = 1 and f % 100 != 11',
  'one: n % 10 = 1 and n % 100 != 11; few: n % 10 = 2..4 and n % 100 != 12..14; many: n % 10 = 0 or n % 10 = 5..9 or n % 100 = 11..14',
  'one: n = 1; two: n = 2; few: n = 0 or n % 100 = 3..10; many: n % 100 = 11..19',
  'one: n % 10 = 1,2 and n % 100 != 11,12',
  'zero: n = 0; one: n = 1',
  'one: v = 0 and i % 100 = 1 or f % 100 = 1; two: v = 0 and i % 100 = 2 or f % 100 = 2; few: v = 0 and i % 100 = 3..4 or f % 100 = 3..4',
  'one: v = 0 and i % 10 = 1; two: v = 0 and i % 10 = 2; few: v = 0 and i % 100 = 0,20,40,60,80; many: v != 0',
  'zero: n = 0; one: n = 1; two: n % 100 = 2,22,42,62,82 or n % 1000 = 0 and n % 100000 = 1000..20000,40000,60000,80000 or n != 0 and n % 1000000 = 100000; few: n % 100 = 3,23,43,63,83; many: n != 1 and n % 100 = 1,21,41,61,81',
  'zero: n = 0; one: i = 0,1 and n != 0',
  'one: n = 1; two: n = 2',
  'one: i = 0 or n = 1; few: n = 2..10',
  'one: n = 0..1 or n = 11..99',
  'zero: i = 0; one: i = 1; few: i = 2,3,4,5,6',
  'one: n = 1,11; two: n = 2,12; few: n = 3,13',
  'one: n = 1,5',
  'one: i = 1; many: i = 0 or i % 100 = 2..20,40,60,80',
  'one: n = 1; two: n = 2,3; few: n = 4',
  'one: n = 1..4 or n % 100 = 1..4,21..24,41..44,61..64,81..84; many: n = 5 or n % 100 = 5',
  'many: n = 11,8,80..89,800..899',
  'one: i % 10 = 1 and i % 100 != 11; two: i % 10 = 2 and i % 100 != 12; many: i % 10 = 7,8 and i % 100 != 17,18',
  'one: n = 1; many: n % 10 = 4 and n % 100 != 14',
  'few: n % 10 = 6,9 or n = 10',
];

// --- Plural rules -------------------------------------------------------------------------------

function parseRules(text) {
  if (!text) return [];
  return text.split(';').map(rule => {
    const [category, condition] = rule.split(':').map(s => s.trim());
    const or = condition.split(' or ').map(and => and.split(' and ').map(relation => {
      const match = /^([nivwfte]) ?(?:% ?(\d+))? ?(!?=) ?(.+)$/u.exec(relation.trim());
      if (!match) throw new Error('bad plural relation ' + relation);
      const ranges = match[4].split(',').map(r => r.split('..').map(Number));
      return { operand: match[1], mod: match[2] ? Number(match[2]) : undefined, negate: match[3] === '!=', ranges };
    }));
    return { category, or };
  });
}

// The operands of a displayed decimal: integer digits, fraction digits (as shown, with trailing
// zeros) and the compact exponent, which moves digits from the fraction into the integer. ICU
// compares doubles: `n` is the value, `i` its integer part's last 18 digits.
export function pluralOperands(int, frac, e = 0) {
  if (e > 0) {
    const moved = frac.padEnd(e, '0');
    int = (int + moved.slice(0, e)).replace(/^0+(?=\d)/u, '');
    frac = moved.slice(e);
  } else if (e < 0) {
    // A negative scientific exponent moves integer digits into the fraction.
    const moved = int.padStart(1 - e, '0');
    frac = moved.slice(e) + frac;
    int = moved.slice(0, e).replace(/^0+(?=\d)/u, '');
  }
  const trimmed = frac.replace(/0+$/u, '');
  const fraction = digits => Number(digits.slice(0, 19) || '0');
  return { n: Number(int + '.' + (frac || '0')), i: Number(int.slice(-18)), v: frac.length, w: trimmed.length,
    f: fraction(frac), t: fraction(trimmed), e };
}

function selectPlural(rules, operands) {
  for (const { category, or } of rules) {
    if (or.some(and => and.every(({ operand, mod, negate, ranges }) => {
      let value = operands[operand];
      let inside = value === Math.floor(value);
      if (mod !== undefined) value %= mod;
      inside &&= ranges.some(([low, high = low]) => value >= low && value <= high);
      return inside !== negate;
    }))) return category;
  }
  return 'other';
}

// Plural probes: each value with 0 to 3 fraction digits shown.
export const PLURAL_PROBES = (() => {
  const values = [];
  for (let n = 0; n <= 230; n++) values.push([n, 0]);
  for (const n of [1000, 1001, 1002, 1011, 1100, 10000, 100000, 1000000, 1000001, 2000000, 10000000, 100000000, 1000000000]) {
    values.push([n, 0]);
  }
  for (let n = 0; n <= 230; n++) values.push([n / 10, 1]);
  for (let n = 0; n <= 230; n++) values.push([n / 100, 2]);
  for (let n = 0; n <= 30; n++) values.push([n, 1], [n, 2], [n / 1000, 3]);
  return values;
})();

const ruleCache = new Map();
// The rule text (one of the rules above) that agrees with ICU for this locale and type.
export function pluralRulesFor(locale, type = 'cardinal') {
  const key = locale + '\u0000' + type;
  if (ruleCache.has(key)) return ruleCache.get(key);
  const selectors = [0, 1, 2, 3].map(digits => new Intl.PluralRules(locale,
    { type, minimumFractionDigits: digits, maximumFractionDigits: digits }));
  const categories = new Set(selectors[0].resolvedOptions().pluralCategories);
  let found;
  for (const text of CARDINAL_RULES) {
    const rules = parseRules(text);
    if (rules.some(rule => !categories.has(rule.category))) continue;
    const agrees = PLURAL_PROBES.every(([value, digits]) => {
      const [int, frac = ''] = value.toFixed(digits).split('.');
      return selectors[digits].select(value) === selectPlural(rules, pluralOperands(int, frac));
    });
    if (agrees) { found = text; break; }
  }
  ruleCache.set(key, found);
  return found;
}

// --- Decimal arithmetic -------------------------------------------------------------------------

// The shortest decimal that round-trips the magnitude of `x`: value = N * 10^Q.
function shortest(x) {
  if (x === 0) return { N: 0n, Q: 0 };
  const [mantissa, exponent] = Math.abs(x).toExponential().split('e');
  const digits = mantissa.replace('.', '');
  return { N: BigInt(digits), Q: Number(exponent) - (digits.length - 1) };
}

// ICU's DecimalQuantity::_setToDoubleFast: the approximate digits ICU keeps for a double until
// it needs exact ones. Rounding increments other than 1 and 5 divide this approximation.
const POWERS = [1e0, 1e1, 1e2, 1e3, 1e4, 1e5, 1e6, 1e7, 1e8, 1e9, 1e10, 1e11, 1e12, 1e13, 1e14, 1e15, 1e16, 1e17,
  1e18, 1e19, 1e20, 1e21];
function approximate(x) {
  let n = Math.abs(x);
  const exponent = ((new DataView(new Float64Array([n]).buffer).getUint16(6, true) >> 4) & 0x7ff) - 0x3ff;
  if (exponent <= 52 && Number.isInteger(n)) return { N: BigInt(n), Q: 0 };
  if (exponent === -1023 || exponent === 1024) return shortest(x);
  const fracLength = Math.trunc((52 - exponent) / 3.32192809488736234787031942948939017586);
  let i = fracLength;
  if (fracLength >= 0) {
    for (; i >= 22; i -= 22) n *= 1e22;
    n *= POWERS[i];
  } else {
    for (; i <= -22; i += 22) n /= 1e22;
    n /= POWERS[-i];
  }
  const result = Math.floor(n + 0.5);
  return result === 0 ? { N: 0n, Q: 0 } : { N: BigInt(result), Q: -fracLength };
}

const magnitude = ({ N, Q }) => N === 0n ? 0 : N.toString().length - 1 + Q;

const MODES = ['ceil', 'floor', 'expand', 'trunc', 'halfCeil', 'halfFloor', 'halfExpand', 'halfTrunc', 'halfEven'];

// Round N * 10^Q to a multiple of `increment * 10^m`.
function roundAt({ N, Q }, m, increment, mode, negative) {
  let U;
  let rem;
  let den;
  if (Q >= m) {
    U = N * 10n ** BigInt(Q - m);
    rem = 0n;
    den = 1n;
  } else {
    // (Far below the rounding position only the digits' size matters: an exact string can have
    // an exponent of millions.)
    den = 10n ** BigInt(Math.min(m - Q, N.toString().length + 2));
    U = N / den;
    rem = N % den;
  }
  const step = BigInt(increment);
  const q = U / step;
  rem += (U % step) * den;
  den *= step;
  let up = false;
  if (rem !== 0n) {
    const half = 2n * rem === den ? 0 : 2n * rem > den ? 1 : -1;
    up = {
      ceil: !negative, floor: negative, expand: true, trunc: false,
      halfCeil: half > 0 || half === 0 && !negative, halfFloor: half > 0 || half === 0 && negative,
      halfExpand: half >= 0, halfTrunc: half > 0, halfEven: half > 0 || half === 0 && q % 2n === 1n,
    }[mode];
  }
  return { N: (q + (up ? 1n : 0n)) * step, Q: m };
}

// ICU's RoundingImpl::apply: the rounded value and the fraction digits it shows at least.
function applyRounding(value, rounding, negative) {
  const { type, minFrac, maxFrac, minSig, maxSig, increment, mode, strip } = rounding;
  const zero = value.N === 0n;
  let result;
  let minFraction;
  if (type === 'f') {
    result = roundAt(value, -maxFrac, increment, mode, negative);
    minFraction = minFrac;
  } else if (type === 's') {
    result = zero ? value : roundAt(value, magnitude(value) - maxSig + 1, 1, mode, negative);
    minFraction = Math.max(0, -((result.N === 0n ? 0 : magnitude(result)) - minSig + 1));
  } else {
    const fractionMag = -maxFrac;
    let significantMag = (zero ? 0 : magnitude(value)) - maxSig + 1;
    const relaxed = type === 'm';
    const roundingMag = relaxed ? Math.min(fractionMag, significantMag) : Math.max(fractionMag, significantMag);
    result = value;
    if (!zero) {
      const upper = magnitude(value);
      result = roundAt(value, roundingMag, 1, mode, negative);
      if (result.N !== 0n && magnitude(result) !== upper && fractionMag === significantMag) significantMag += 1;
    }
    const fractionDisplay = -minFrac;
    const significantDisplay = (result.N === 0n ? 0 : magnitude(result)) - minSig + 1;
    const display = relaxed ? (significantMag <= fractionMag ? significantDisplay : fractionDisplay)
      : significantMag <= fractionMag ? fractionDisplay : significantDisplay;
    minFraction = Math.max(0, -display);
  }
  if (strip && isInteger(result)) minFraction = 0;
  return { value: result, minFraction };
}

function isInteger({ N, Q }) {
  return Q >= 0 || N % 10n ** BigInt(-Q) === 0n;
}

// The integer and fraction digits shown for a rounded value.
function displayed({ N, Q }, minFraction, minInt) {
  let digits = N.toString();
  let q = Q;
  if (N === 0n) q = 0;
  while (q < 0 && digits.length > 1 && digits.endsWith('0')) {
    digits = digits.slice(0, -1);
    q++;
  }
  if (N === 0n) digits = '0';
  let int;
  let frac;
  if (q >= 0) {
    int = digits + '0'.repeat(q);
    frac = '';
  } else {
    const padded = digits.padStart(-q + 1, '0');
    int = padded.slice(0, padded.length + q);
    frac = padded.slice(padded.length + q);
  }
  int = int.replace(/^0+(?=\d)/u, '');
  frac = frac.padEnd(minFraction, '0');
  return { int: int.padStart(minInt, '0'), frac };
}

// --- The model ----------------------------------------------------------------------------------

function group(int, { primary, secondary, minGrouping }) {
  if (!minGrouping || int.length < primary + minGrouping) return [int];
  const groups = [int.slice(-primary)];
  let rest = int.slice(0, -primary);
  while (rest.length > secondary) {
    groups.unshift(rest.slice(-secondary));
    rest = rest.slice(0, -secondary);
  }
  if (rest) groups.unshift(rest);
  return groups;
}

// The number as the formatter rounds and scales it: digits and plural keys, before the affixes.
// `x` is a double or an exact value from exactValue.
function quantity(spec, x) {
  const exact = typeof x === 'object';
  const negative = exact ? x.negative : x < 0 || Object.is(x, -0);
  const { type, increment } = spec.rounding;
  let value = exact ? x : type === 'f' && increment !== 1 && increment !== 5 ? approximate(x) : shortest(x);
  value = { N: value.N, Q: value.Q + spec.shift };
  let divisor = 0;
  let rounded;
  if (spec.scientific && value.N !== 0n) {
    // ICU's ScientificHandler: the exponent of the leading digit (a multiple of the interval for
    // engineering notation), again for the next magnitude when rounding carries into it.
    const mag = magnitude(value);
    const exponentOf = m => m - (spec.scientific.interval > 1 ? ((m % spec.scientific.interval) + spec.scientific.interval) % spec.scientific.interval : 0);
    divisor = exponentOf(mag);
    rounded = applyRounding({ N: value.N, Q: value.Q - divisor }, spec.rounding, negative);
    if (rounded.value.N !== 0n && magnitude(rounded.value) !== mag - divisor) {
      const next = exponentOf(mag + 1);
      if (next !== divisor) {
        rounded = applyRounding({ N: rounded.value.N, Q: rounded.value.Q - (next - divisor) }, spec.rounding, negative);
        divisor = next;
      }
    }
  } else if (spec.compact && value.N !== 0n) {
    const mag = magnitude(value);
    divisor = divisorFor(spec, mag);
    rounded = applyRounding({ N: value.N, Q: value.Q - divisor }, spec.rounding, negative);
    if (rounded.value.N !== 0n && magnitude(rounded.value) !== mag - divisor) {
      const next = divisorFor(spec, mag + 1);
      if (next !== divisor) {
        rounded = applyRounding({ N: rounded.value.N, Q: rounded.value.Q - (next - divisor) }, spec.rounding, negative);
        divisor = next;
      }
    }
  } else {
    rounded = applyRounding(value, spec.rounding, negative);
  }
  const zero = rounded.value.N === 0n;
  const patternMag = zero || spec.scientific ? 0 : Math.max(0, magnitude(rounded.value) + divisor);
  const { int, frac } = displayed(rounded.value, rounded.minFraction, spec.rounding.minInt);
  return { negative, zero, int, frac, divisor, patternMag };
}

function divisorFor(spec, mag) {
  const { magnitudes } = spec;
  return magnitudes[Math.max(0, Math.min(mag, magnitudes.length - 1))].divisor;
}

// The plural key of the affixes: the compact pattern's form (of the scaled number) and the unit
// or currency name's form (of the whole number, with the compact exponent).
function pluralKey(spec, { negative, int, frac, divisor }) {
  const sign = negative ? '-' : '+';
  if (!spec.rules) return sign;
  const own = selectPlural(spec.rules, pluralOperands(int, frac, divisor));
  if (!spec.compact) return sign + own;
  return sign + selectPlural(spec.rules, pluralOperands(int, frac)) + '/' + own;
}

function numberText(spec, q) {
  return affixText(numberParts(spec, q));
}

// The number's own parts, as ICU's formatToParts gives them: integer runs between group
// separators, then the decimal separator and the fraction.
function numberParts(spec, { int, frac, divisor }) {
  const map = text => text.replace(/\d/gu, d => spec.digits[Number(d)]);
  const parts = [];
  for (const [index, run] of group(int, spec.grouping).entries()) {
    if (index) parts.push({ type: 'group', value: spec.group });
    parts.push({ type: 'integer', value: map(run) });
  }
  if (frac) parts.push({ type: 'decimal', value: spec.decimal }, { type: 'fraction', value: map(frac) });
  // Scientific notation: the separator, the exponent's sign and its digits.
  if (spec.scientific) {
    parts.push(...spec.scientific.separator, ...divisor < 0 ? spec.scientific.minus : [],
      { type: 'exponentInteger', value: map(String(Math.abs(divisor))) });
  }
  return parts;
}

// The parts of `x` formatted with `spec` (undefined when the spec has no text for its plural form).
export function formatPartsModel(spec, x) {
  if (typeof x === 'object') return formatExactModel(spec, x);
  if (Number.isNaN(x)) return spec.nan;
  if (x === Infinity) return spec.infinity;
  if (x === -Infinity) return spec.negativeInfinity;
  const q = quantity(spec, x);
  return assemble(spec, q);
}

// A pattern that spells its number out (French `mille`, Arabic `كيلومتران`) is kept under the
// plural key and the number it stands for, `+one=1`, with this in place of a suffix.
const OMIT = 'omit';
const omitsNumber = affixes => affixes[1][0]?.type === OMIT;

function affixesFor(spec, q) {
  if (q.zero) return q.negative ? spec.negativeZero : spec.zero;
  const map = spec.magnitudes[Math.min(q.patternMag, spec.magnitudes.length - 1)].affixes;
  const key = pluralKey(spec, q);
  return !q.frac && map.get(key + '=' + q.int) || map.get(key);
}

// The parts around and of a rounded number, or undefined when the spec has no text for its form.
function assemble(spec, q) {
  const affixes = affixesFor(spec, q);
  return affixes && (omitsNumber(affixes) ? [...affixes[0]] : [...affixes[0], ...numberParts(spec, q), ...affixes[1]]);
}

function formatExactModel(spec, x) {
  return assemble(spec, quantity(spec, x));
}

// ECMA-402's StringToIntlMathematicalValue as V8 applies it to a string argument of `format`: the
// trimmed text as a StrNumericLiteral, exact (`{ negative, N, Q }`, the value N * 10^Q), except
// that text that is not one is NaN and decimal text whose Number is infinite is that infinity
// (`0x...` text is exact however large). A `bigint` is exact too.
export function exactValue(x) {
  if (typeof x === 'bigint') return { negative: x < 0n, N: x < 0n ? -x : x, Q: 0 };
  const text = x.trim();
  const number = Number(text);
  if (Number.isNaN(number)) return number;
  if (/^0[box]/iu.test(text)) return { negative: false, N: BigInt(text), Q: 0 };
  if (!Number.isFinite(number)) return number;
  const [, sign, int = '', frac = '', exponent = '0'] = /^([+-]?)(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/iu.exec(text);
  return { negative: sign === '-', N: BigInt(int + frac || '0'), Q: Number(exponent) - frac.length };
}

// Strings and bigints the formatter is checked on when a program formats exact values.
const EXACT_SAMPLES = ['0', '-0', '1', '-1', '0.5', '1.005', '-1.005', '2.5', '-2.5', '0.125', '4.35', '99.95', '999999.5', '9.995',
  '123456789012345678901234567890.123456789', '0.000000000000000000000001', '1e21', '-1e-7', '12345678901234567890',
  '1000000000000000000001', '0x1F', '0x' + 'f'.repeat(300), '0b101', '0o17', '  42  ', '', '.5', '5.', '+5', 'abc', 'Infinity', '-Infinity', '1e400',
  '-1e400', '1e-30', '-1e-400', '1500', '-0.0', '0.001', '1e6', '2e6', '999.9999', '0.0045',
  0n, -1n, 7n, 10n ** 30n + 1n, -(2n ** 70n), 999999999999999999999n, 1000n, 1500000n];

export function formatModel(spec, x) {
  const parts = formatPartsModel(spec, x);
  return parts && affixText(parts);
}

const affixText = list => list.map(p => p.value).join('');

// --- Deriving a spec ----------------------------------------------------------------------------

const NUMERIC_PARTS = new Set(['integer', 'group', 'decimal', 'fraction', 'exponentSeparator', 'exponentMinusSign', 'exponentInteger']);

// The parts before and after the number in ICU's parts, and the number's text between them (a
// scientific exponent can have literals between its separator and sign).
function split(parts) {
  const first = parts.findIndex(p => NUMERIC_PARTS.has(p.type));
  let last = -1;
  parts.forEach((p, i) => { if (NUMERIC_PARTS.has(p.type)) last = i; });
  if (first < 0) return undefined;
  const separator = parts.findIndex(p => p.type === 'exponentSeparator');
  if (parts.slice(first, last + 1).some((p, i) => !NUMERIC_PARTS.has(p.type) && !(p.type === 'literal' && separator >= 0 && first + i > separator))) return undefined;
  return [plainParts(parts.slice(0, first)), affixText(parts.slice(first, last + 1)), plainParts(parts.slice(last + 1))];
}

// Parts with only their type and value (Intl.RelativeTimeFormat's also name the unit).
const plainParts = list => list.map(({ type, value }) => ({ type, value }));

const SAMPLES = (() => {
  const values = [0, -0, 1, -1, 2, 0.5, -0.5, 1.5, 2.5, -2.5, 0.125, 1.005, 999.995, 9.995, 0.045, 1e-7, 1e-10, 123.456,
    1234.5678, 12345.678, 999999.5, 1e21, 1.7976931348623157e308, 5e-324, 0.1, 0.2, 0.3, 1 / 3, 2 / 3, 99.95, 999.95,
    9999.5, 99999, 999950, 1e15, 1.5e20, 123456789.125, 1000, 1500, 10000, 100000, 1e6, 2e6, 12345678901234567890,
    0.001, 0.005, 0.015, 0.0045, 21, 22, 101, 111, 1000001, 4.35, 1.45, 8.345, 0.95, 0.0095];
  for (let e = -12; e <= 24; e++) values.push(10 ** e, -(10 ** e), 10 ** e * 1.5, 10 ** e * 9.99, 10 ** e * 2.5);
  let seed = 20241217;
  const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let i = 0; i < 240; i++) {
    const r = next();
    const s = next();
    values.push((r - 0.5) * 10 ** Math.round(s * 30 - 12), Math.round(r * 1e6) / 1000, Math.round((s - 0.5) * 1e4) / 8,
      -(Math.round(s * 1000) / 100 + 0.005), Math.round(r * 100) + 0.5);
  }
  return values;
})();

// Values that display each plural form at each magnitude: their affixes fill the spec.
function affixPool(compact) {
  const values = [];
  for (let n = 0; n <= 25; n++) values.push(n);
  for (const n of [100, 101, 102, 103, 105, 111, 112, 121, 1000, 1001, 1e6, 2e6, 1e7, 0.1, 0.2, 0.5, 1.1, 1.2, 1.5, 2.1, 2.5,
    0.01, 0.02, 1.01, 1.25, 21.5, 0.001, 1e21, 2e21, 1.5e22, 1e25, 1e40, 1.7976931348623157e308,
    123456789012345680000,
    // Fractions whose last digits select a plural form of their own.
    0.04, 0.06, 0.09, 0.11, 0.12, 0.13, 1.4, 1.6, 1.9, 2.04, 5.46, 10.11, 1e-25, 5e-324]) values.push(n);
  if (compact) {
    for (let mag = 1; mag <= 24; mag++) {
      for (const k of [1, 1.1, 1.5, 2, 3, 4, 5, 6, 9.99, 11, 12, 13, 21, 22, 23, 25, 32, 49, 101, 122, 123]) values.push(k * 10 ** mag);
    }
    // Above the largest pattern (trillions) the number shown keeps growing: every plural form
    // of it there.
    for (let mag = 15; mag <= 22; mag++) {
      for (const k of [1, 2, 3, 4, 6, 9, 11, 21]) values.push(10 ** mag + k * 1e12);
    }
  }
  return values;
}

const DIGIT_OPTIONS = ['minimumIntegerDigits', 'minimumFractionDigits', 'maximumFractionDigits',
  'minimumSignificantDigits', 'maximumSignificantDigits', 'roundingIncrement', 'roundingMode', 'roundingPriority',
  'trailingZeroDisplay'];

// A `typed` spec also keeps the type of each part (for formatToParts); `ranges` adds the text
// of formatRange (see rangeSpec).
// With `exact`, the spec is also checked on strings and bigints (see exactValue).
export function numberFormatSpec(locales, options, typed = false, ranges = false, exact = false) {
  const format = new Intl.NumberFormat(locales, options);
  const result = formatSpec(format, options, () => false, typed || ranges, exact);
  return ranges ? { ...result, text: result.text + '\u0005' + rangeSpec(format, result.spec) } : result;
}

// --- Ranges -------------------------------------------------------------------------------------
//
// ICU formats a range from the two numbers' digits and their affixes: when the two format alike
// it gives the first with an approximately sign (`~$3.00`); otherwise both, with the locale's
// range separator, and with affixes they share collapsed or repeated (and spacing around the
// separator) by heuristics that depend only on the two affixes (numrange_impl.cpp). The spec
// keeps, for every affix set (`entry`) a number can take, its approximately form, and for every
// two of them the text before, between and after the two numbers.

const RANGE_NUMERIC = new Set([...NUMERIC_PARTS, 'infinity']);

// The affix set and number parts of `x`: the entry's key is its serialized affixes.
function rangeEntry(spec, x) {
  const text = list => list.flatMap(p => [p.type, p.value]).join('\u0004');
  if (x === Infinity || x === -Infinity) {
    const parts = x > 0 ? spec.infinity : spec.negativeInfinity;
    return { key: '\u0008' + text(parts), number: parts.filter(p => RANGE_NUMERIC.has(p.type)) };
  }
  const q = quantity(spec, x);
  const affixes = affixesFor(spec, q);
  // (A literal inside a scientific exponent is left out, as the run-time formatter does; the
  // check against ICU then fails for such a format.)
  return { key: text(affixes[0]) + '\u0003' + text(affixes[1]),
    number: omitsNumber(affixes) ? [] : numberParts(spec, q).filter(p => RANGE_NUMERIC.has(p.type)) };
}

// The parts of ICU's formatRangeToParts around the numbers: before the first, between them and
// after the second (one number for the approximately form).
function rangeTemplate(parts, count) {
  const sections = [[]];
  let inside = false;
  for (const part of parts) {
    const numeric = RANGE_NUMERIC.has(part.type);
    if (numeric && !inside) sections.push([]);
    if (!numeric && inside) sections.push([]);
    inside = numeric;
    sections.at(-1).push({ type: part.type, value: part.value, source: part.source });
  }
  if (sections.length === 2 * count) sections.push([]);
  if (sections.length !== 2 * count + 1) return undefined;
  return sections.filter((_, index) => index % 2 === 0);
}

export function rangePartsModel(range, spec, a, b) {
  const first = rangeEntry(spec, a);
  const second = rangeEntry(spec, b);
  const join = parts => parts.map(p => p.value).join('');
  const sourced = (list, source) => list.map(({ type, value }) => ({ type, value, source }));
  if (first.key === second.key && join(first.number) === join(second.number)) {
    const approximate = range.approximate.get(first.key);
    return approximate && [...approximate[0], ...sourced(first.number, 'shared'), ...approximate[1]];
  }
  const template = range.templates.get(first.key + '\u0000' + second.key);
  return template && [...template[0], ...sourced(first.number, 'startRange'), ...template[1],
    ...sourced(second.number, 'endRange'), ...template[2]];
}

function rangeSpec(format, spec) {
  const samples = new Map();
  const pool = [...affixPool(spec.compact), ...SAMPLES.slice(0, 120)].flatMap(x => [x, -x]);
  for (const x of [...pool, Infinity, -Infinity]) {
    if (Number.isNaN(x)) continue;
    const { key } = rangeEntry(spec, x);
    if (!samples.has(key)) samples.set(key, []);
    if (samples.get(key).length < 6) samples.get(key).push(x);
  }
  const range = { approximate: new Map(), templates: new Map() };
  const parts = (a, b) => format.formatRangeToParts(a, b);
  for (const [key, [x]] of samples) {
    const template = rangeTemplate(parts(x, x), 1);
    if (!template) unsupported(`the range of ${x} and ${x} is ${JSON.stringify(format.formatRange(x, x))}, which is not one run of digits`);
    range.approximate.set(key, template);
  }
  const text = x => formatModel(spec, x);
  for (const [first, xs] of samples) {
    for (const [second, ys] of samples) {
      const pair = xs.flatMap(x => ys.map(y => [x, y])).find(([x, y]) => text(x) !== text(y));
      if (!pair) continue;
      const template = rangeTemplate(parts(...pair), 2);
      if (!template) unsupported(`the range of ${pair.join(' and ')} is ${JSON.stringify(format.formatRange(...pair))}, which is not two runs of digits`);
      range.templates.set(first + '\u0000' + second, template);
    }
  }
  // Check the model against ICU on pairs of every two entries and on a spread of values.
  const check = (a, b) => {
    const got = JSON.stringify(rangePartsModel(range, spec, a, b));
    const want = JSON.stringify(parts(a, b).map(({ type, value, source }) => ({ type, value, source })));
    if (got !== want) unsupported(`the range of ${a} and ${b} is ${want}, but the model gives ${got}`);
  };
  for (const xs of samples.values()) for (const ys of samples.values()) for (const x of xs.slice(0, 3)) for (const y of ys.slice(0, 3)) check(x, y);
  const spread = SAMPLES.filter(Number.isFinite);
  for (let i = 0; i < spread.length; i += 3) check(spread[i], spread[(i * 7 + 1) % spread.length]);
  const encode = list => list.flatMap(p => [p.type, p.value, p.source]).join('\u0004');
  return [
    ...[...range.approximate].map(([key, [before, after]]) => ['E', key, encode(before), encode(after)].join('\u0007')),
    ...[...range.templates].map(([key, sections]) => ['T', ...key.split('\u0000'), ...sections.map(encode)].join('\u0007')),
  ].join('\u0006');
}

// The units of Intl.RelativeTimeFormat, in the order of a formatter value's specs (see
// relativeTimeValueSpec and native/src/host/intl.rs's `relative_unit`).
export const RELATIVE_UNITS = ['second', 'minute', 'hour', 'day', 'week', 'month', 'quarter', 'year'];

// A formatter value's spec: the typed spec of every unit, separated by U+000F.
export function relativeTimeValueSpec(locales, options) {
  const specs = RELATIVE_UNITS.map(unit => relativeTimeSpec(locales, { ...options, __unit: unit }, true));
  return { text: specs.map(spec => spec.text).join('\u000f'), resolved: specs[0].resolved };
}

// Intl.RelativeTimeFormat's `format(value, unit)` for one unit: the number formatted as the
// locale's decimal format, with the text of the unit, sign and plural form around it, and with
// `numeric: 'auto'` the phrases of particular values (`yesterday`, `now`).
// The spec's first section is the unit's singular name (formatToParts' `unit`); with `typed`,
// the number spec keeps the type of each part.
export function relativeTimeSpec(locales, options, typed = false) {
  const { __unit: unit, ...rest } = options ?? {};
  const relative = new Intl.RelativeTimeFormat(locales, rest);
  const resolved = relative.resolvedOptions();
  const singular = relative.formatToParts(100, unit).find(part => part.unit)?.unit ?? unit;
  // ICU formats the number with its locale's decimal format, rounding half to even.
  const numbers = new Intl.NumberFormat(resolved.locale, { numberingSystem: resolved.numberingSystem });
  const format = {
    format: x => relative.format(x, unit),
    formatToParts: x => relative.formatToParts(x, unit),
    // (ICU keeps the six fraction digits of the POSIX locale's pattern here.)
    resolvedOptions: () => ({ ...numbers.resolvedOptions(), roundingMode: 'halfEven',
      ...(resolved.locale.endsWith('-va-posix') ? { maximumFractionDigits: 6 } : {}) }),
    relative: true,
  };
  // With `numeric: 'auto'`, ICU's RelativeDateTimeFormatter gives a phrase for an offset whose
  // hundredfold rounds to -200, -100, 0, 100 or 200 (`1.004` is `tomorrow`), when the locale has one.
  const always = new Intl.RelativeTimeFormat(resolved.locale, { ...rest, numeric: 'always' });
  // (A phrase can also be what `always` gives for one, as Maltese `il-kwart li għadda` is, and
  // still take the offsets that round to it.)
  const differs = x => relative.format(x, unit) !== always.format(x, unit);
  const specials = [-2, -1, 0, 1, 2].filter(k => differs(k) || differs(k + (k < 0 ? -0.004 : 0.004)))
    .map(k => [k, relative.format(k, unit)]);
  const special = new Set(specials.map(([k]) => k));
  const skip = x => special.has(autoOffset(x));
  for (const x of [-2.004, -1.996, -1.005, -0.995, -0.004, -0, 0.0049, 0.995, 1.004, 2.0049, 1.9951]) {
    const want = relative.format(x, unit);
    if (want !== always.format(x, unit) && !skip(x)) unsupported(`${x} formats as ${JSON.stringify(want)}, unlike the model`);
    if (skip(x) && want !== specials.find(([k]) => k === autoOffset(x))[1]) unsupported(`${x} formats as ${JSON.stringify(want)}`);
  }
  const spec = formatSpec(format, {}, skip, typed);
  return { ...spec, text: [singular, ...specials.flat(), spec.text].join('\u0005'), resolved };
}

// ICU's offset test: the hundredfold rounded half away from zero, within (-2.1, 2.1), as whole
// offsets (undefined otherwise).
export function autoOffset(x) {
  if (!(x > -2.1 && x < 2.1)) return undefined;
  const hundred = x * 100;
  const rounded = Math.trunc(hundred < 0 ? hundred - 0.5 : hundred + 0.5);
  return rounded % 100 === 0 ? rounded / 100 : undefined;
}

// The spec of a formatter (an Intl.NumberFormat, or an adapter with its methods), whose style
// options are `options`; values for which `skip` holds are not checked.
function formatSpec(format, options, skip = () => false, typed = false, exact = false) {
  const resolved = format.resolvedOptions();
  const compact = resolved.notation === 'compact';
  // Digits: the numbering system's ten glyphs, in order.
  const digits = [...new Intl.NumberFormat('en', { numberingSystem: resolved.numberingSystem, useGrouping: false,
    minimumIntegerDigits: 10 }).format(123456789)];
  if (digits.length !== 10 || new Set(digits).size !== 10) unsupported(`numbering system '${resolved.numberingSystem}' is not decimal`);
  // Separators and grouping sizes, from the same style with grouping always on and a fraction.
  const probeOptions = Object.fromEntries(Object.entries(options ?? {}).filter(([key]) => !DIGIT_OPTIONS.includes(key)
    && !['notation', 'compactDisplay', 'useGrouping', 'signDisplay'].includes(key)));
  const probe = new Intl.NumberFormat(resolved.locale, { ...probeOptions, numberingSystem: resolved.numberingSystem,
    useGrouping: 'always', minimumFractionDigits: 1, maximumFractionDigits: 1 }).formatToParts(123456789012345.5);
  // (Code points: some numbering systems' digits are surrogate pairs.)
  const integers = probe.filter(p => p.type === 'integer').map(p => [...p.value].length);
  const grouping = { primary: integers.at(-1), secondary: integers.length > 2 ? integers.at(-2) : integers.at(-1), minGrouping: 0 };
  const groupSymbol = probe.find(p => p.type === 'group')?.value ?? '';
  const decimal = probe.find(p => p.type === 'decimal')?.value ?? '.';
  if (resolved.useGrouping !== false && integers.length > 1) {
    const plain = new Intl.NumberFormat(resolved.locale, { ...probeOptions, numberingSystem: resolved.numberingSystem,
      useGrouping: resolved.useGrouping, maximumFractionDigits: 0 });
    // (A percentage shows a hundred times the value.)
    const unit = resolved.style === 'percent' ? 100 : 1;
    for (let min = 1; min <= 4; min++) {
      if (plain.formatToParts(10 ** (grouping.primary + min - 1) / unit).some(p => p.type === 'group')) {
        grouping.minGrouping = min;
        break;
      }
    }
  }
  const rounding = roundingOf(resolved);
  // Intl.RelativeTimeFormat throws for values that are not finite (the caller checks).
  const special = x => format.relative ? [] : plainParts(format.formatToParts(x));
  const spec = {
    digits, decimal, group: groupSymbol, grouping, rounding, shift: resolved.style === 'percent' ? 2 : 0, compact, typed,
    nan: special(NaN), infinity: special(Infinity), negativeInfinity: special(-Infinity),
    rules: undefined, ruleText: '', magnitudes: [], scientific: undefined,
  };
  if (resolved.notation === 'scientific' || resolved.notation === 'engineering') {
    // The parts between the mantissa and the exponent's digits, for a positive and a negative
    // exponent: the separator, then for a negative one any literal and the minus sign.
    const exponent = x => {
      const parts = format.formatToParts(x);
      const start = parts.findIndex(p => p.type === 'exponentSeparator');
      const end = parts.findIndex(p => p.type === 'exponentInteger');
      if (start < 0 || end < start) unsupported(`${x} formats as ${JSON.stringify(format.format(x))}, which has no exponent`);
      return plainParts(parts.slice(start, end));
    };
    const separator = exponent(1e5);
    const negative = exponent(1e-5);
    if (JSON.stringify(negative.slice(0, separator.length)) !== JSON.stringify(separator)) unsupported('the exponent separator depends on its sign');
    spec.scientific = { interval: resolved.notation === 'engineering' ? 3 : 1, separator, minus: negative.slice(separator.length) };
  }
  const affixesOf = x => {
    const all = format.formatToParts(x);
    // A pattern without the number is all prefix.
    if (!spec.scientific && !all.some(p => NUMERIC_PARTS.has(p.type) || p.type === 'nan' || p.type === 'infinity')) {
      return [plainParts(all), '', [{ type: OMIT, value: '\u0007' }]];
    }
    const parts = split(all);
    if (!parts) unsupported(`${x} formats as ${JSON.stringify(format.format(x))}, which is not one run of digits`);
    return parts;
  };
  // Zero never shows when it is a phrase (`today`): any affixes do.
  const zero = affixesOf(skip(0) ? 3 : 0);
  const negativeZero = affixesOf(skip(-0) ? -3 : -0);
  spec.zero = [zero[0], zero[2]];
  spec.negativeZero = [negativeZero[0], negativeZero[2]];
  // Divisors of each magnitude (compact notation).
  const magnitudes = compact ? 25 : 1;
  for (let mag = 0; mag < magnitudes; mag++) {
    let divisor = 0;
    if (compact) {
      // (Of one thousand French spells the number out: two of them show it.)
      const sample = format.formatToParts(10 ** mag).some(p => NUMERIC_PARTS.has(p.type)) ? 10 ** mag : 2 * 10 ** mag;
      const text = affixesOf(sample)[1];
      const shown = [...text].filter(c => digits.includes(c)).length;
      divisor = mag - (shown - 1);
    }
    spec.magnitudes.push({ divisor, affixes: new Map() });
  }
  // Affixes for each magnitude and plural key, from values that display them.
  const collect = keyed => {
    for (const m of spec.magnitudes) m.affixes = new Map();
    for (const x of affixPool(compact).flatMap(x => [x, -x]).filter(x => !skip(x))) {
      const q = quantity(spec, x);
      if (q.zero) continue;
      let key = keyed ? pluralKey(spec, q) : q.negative ? '-' : '+';
      const parts = affixesOf(x);
      const entry = [parts[0], parts[2]];
      if (omitsNumber(entry)) {
        // For one value, or for a whole plural form.
        if (!q.frac) key += '=' + q.int;
      } else {
        const expected = numberText(spec, q);
        if (parts[1] !== expected) unsupported(`${x} formats as ${JSON.stringify(parts[1])}, but the model gives ${JSON.stringify(expected)}`);
      }
      const target = spec.magnitudes[Math.min(q.patternMag, spec.magnitudes.length - 1)].affixes;
      const seen = target.get(key);
      const text = affixes => affixes.map(typed ? JSON.stringify : affixText).join('\u0000');
      if (seen && text(seen) !== text(entry)) return false;
      target.set(key, entry);
    }
    return true;
  };
  if (!collect(false)) {
    const text = pluralRulesFor(resolved.locale);
    if (text === undefined) unsupported(`the format depends on plural forms of ${resolved.locale}, whose rules are not known`);
    spec.ruleText = text;
    spec.rules = parseRules(text);
    if (!collect(true)) unsupported('the text around the number varies within a plural form');
  }
  // Fill magnitudes without samples (compact notation above the largest pattern) from below.
  for (let mag = 1; mag < spec.magnitudes.length; mag++) {
    if (!spec.magnitudes[mag].affixes.size) spec.magnitudes[mag].affixes = spec.magnitudes[mag - 1].affixes;
  }
  for (const x of SAMPLES.filter(x => !skip(x) && (Number.isFinite(x) || !format.relative))) {
    const got = formatModel(spec, x);
    const want = format.format(x);
    if (got !== want) unsupported(`${x} formats as ${JSON.stringify(want)}, but the model gives ${JSON.stringify(got)}`);
    if (typed) {
      const parts = JSON.stringify(formatPartsModel(spec, x));
      const expected = JSON.stringify(plainParts(format.formatToParts(x)));
      if (parts !== expected) unsupported(`the parts of ${x} are ${expected}, but the model gives ${parts}`);
    }
  }
  for (const x of exact ? EXACT_SAMPLES : []) {
    const value = exactValue(x);
    const show = typeof x === 'bigint' ? x + 'n' : JSON.stringify(x);
    const got = JSON.stringify(formatPartsModel(spec, value));
    const want = JSON.stringify(plainParts(format.formatToParts(x)));
    if (got !== want) unsupported(`the parts of ${show} are ${want}, but the model gives ${got}`);
  }
  return { spec, text: serialize(spec), resolved };
}

// The rounding settings of resolved NumberFormat or PluralRules options.
function roundingOf(resolved) {
  const auto = resolved.roundingPriority === 'auto';
  return {
    type: auto ? (resolved.minimumSignificantDigits !== undefined ? 's' : 'f') : resolved.roundingPriority === 'morePrecision' ? 'm' : 'l',
    minInt: resolved.minimumIntegerDigits,
    minFrac: resolved.minimumFractionDigits ?? 0, maxFrac: resolved.maximumFractionDigits ?? 0,
    minSig: resolved.minimumSignificantDigits ?? 1, maxSig: resolved.maximumSignificantDigits ?? 21,
    increment: resolved.roundingIncrement, mode: resolved.roundingMode,
    strip: resolved.trailingZeroDisplay === 'stripIfInteger',
  };
}

const serializeRounding = r => [r.type, r.minInt, r.minFrac, r.maxFrac, r.minSig, r.maxSig, r.increment,
  MODES.indexOf(r.mode), r.strip ? 1 : 0].join('\u0002');

// Intl.PluralRules' `select`: the plural form of the number rounded with the digit options.
export function pluralSelectModel(spec, x) {
  if (!Number.isFinite(x)) return 'other';
  const { int, frac } = quantity({ rounding: spec.rounding, shift: 0, compact: false }, x);
  return selectPlural(spec.rules, pluralOperands(int, frac));
}

export function pluralRulesSpec(locales, options) {
  const rules = new Intl.PluralRules(locales, options);
  const resolved = rules.resolvedOptions();
  const text = pluralRulesFor(resolved.locale, resolved.type);
  if (text === undefined) unsupported(`the ${resolved.type} plural rules of ${resolved.locale} are not known`);
  const spec = { rules: parseRules(text), rounding: roundingOf(resolved) };
  for (const x of [...SAMPLES, ...PLURAL_PROBES.map(([value]) => value), NaN, Infinity, -Infinity]) {
    const got = pluralSelectModel(spec, x);
    const want = rules.select(x);
    if (got !== want) unsupported(`${x} is ${want}, but the model gives ${got}`);
  }
  return { spec, text: ['P1', text, serializeRounding(spec.rounding)].join('\u0001'), resolved };
}

// Fields separated by U+0001, their items by U+0002, and an affix set's strings by U+0003. A
// typed spec (`N2`) writes each run of parts as its types and values separated by U+0004.
export function serialize(spec) {
  const { rounding: r, grouping: g } = spec;
  const text = list => spec.typed ? list.flatMap(p => [p.type, p.value]).join('\u0004') : affixText(list);
  const magnitudes = spec.magnitudes.map(m => [m.divisor, ...[...m.affixes].map(([key, [prefix, suffix]]) =>
    [key, text(prefix), text(suffix)].join('\u0003'))].join('\u0002'));
  return [
    spec.typed ? 'N2' : 'N1', spec.digits.join('\u0002'), spec.decimal, spec.group,
    [g.primary, g.secondary, g.minGrouping].join('\u0002'), serializeRounding(r), spec.shift,
    text(spec.nan), text(spec.infinity), text(spec.negativeInfinity), [...spec.zero, ...spec.negativeZero].map(text).join('\u0002'),
    spec.ruleText, spec.scientific ? ['s' + spec.scientific.interval, text(spec.scientific.separator), text(spec.scientific.minus)].join('\u0002')
      : spec.compact ? 1 : 0, ...magnitudes,
  ].join('\u0001');
}

// --- Lists --------------------------------------------------------------------------------------
//
// Intl.ListFormat joins two items with one pattern, and more with a start pattern for the first
// two, a middle pattern for each next one and an end pattern for the last. A pattern's text
// between the items can depend on the next item: Spanish `e` before an `i` sound and `u` before
// an `o` sound, Hebrew `ו-` before a word not in Hebrew script (ICU's listformatter.cpp).

const LIST_RULES = {
  e: item => /^(i.*|hi|hi[^ae].*)$/isu.test(item),
  u: item => /^((o|ho|8).*|11)$/isu.test(item),
  he: item => item.length > 0 && !/^\p{Script=Hebrew}/u.test(item),
};

// The text between two items: the pattern's text, or its alternative when the rule holds.
const listMiddle = ([text, alternative, rule], next) => rule && LIST_RULES[rule](next) ? alternative : text;

export function listPartsModel(spec, items) {
  const parts = [];
  const literal = value => {
    if (!value) return;
    if (parts.at(-1)?.type === 'literal') parts.at(-1).value += value;
    else parts.push({ type: 'literal', value });
  };
  const element = value => { if (value) parts.push({ type: 'element', value }); };
  if (items.length === 2) {
    literal(spec.two.before);
    element(items[0]);
    literal(listMiddle(spec.two.middle, items[1]));
    element(items[1]);
    literal(spec.two.after);
    return parts;
  }
  items.forEach((item, index) => {
    if (index) literal(listMiddle(index === 1 ? spec.start : index === items.length - 1 ? spec.end : spec.middle, item));
    element(item);
  });
  // (Tigrinya and Maori end every list with text of its own.)
  if (items.length > 2) literal(spec.last);
  return parts;
}

export function listFormatSpec(locales, options) {
  const format = new Intl.ListFormat(locales, options);
  const resolved = format.resolvedOptions();
  const between = (items, index) => {
    const text = format.format(items);
    let at = 0;
    const segments = [];
    for (const item of items) {
      const found = text.indexOf(item, at);
      if (found < 0) unsupported(`the list ${JSON.stringify(items)} formats as ${JSON.stringify(text)}`);
      segments.push(text.slice(at, found));
      at = found + item.length;
    }
    segments.push(text.slice(at));
    return index === undefined ? segments : segments[index];
  };
  // A pattern's text before the next item, by the rules that change it.
  const pattern = (items, index) => {
    const at = (next, list = items.with(index, next)) => between(list, index);
    const latin = at('Bq');
    const hebrew = at('\u05e9q');
    if (latin !== hebrew) return [hebrew, latin, 'he'];
    for (const [rule, trigger] of [['e', 'iq'], ['u', 'oq']]) if (at(trigger) !== latin) return [latin, at(trigger), rule];
    return [latin, latin, ''];
  };
  const [before, , after] = between(['Aq', 'Bq']);
  const spec = { last: between(['Aq', 'Bq', 'Cq']).at(-1), two: { before, after, middle: pattern(['Aq', 'Bq'], 1) },
    start: pattern(['Aq', 'Bq', 'Cq', 'Dq'], 1),
    middle: pattern(['Aq', 'Bq', 'Cq', 'Dq'], 2), end: pattern(['Aq', 'Bq', 'Cq', 'Dq'], 3) };
  for (const items of [['Aq', 'Bq', 'Cq'], ['Aq', 'Bq', 'Cq', 'Dq']]) {
    const segments = between(items);
    if (segments[0] || segments.at(-1) !== spec.last) unsupported(`the list ${JSON.stringify(items)} formats as ${JSON.stringify(format.format(items))}`);
  }
  const words = ['', 'i', 'Ignacio', 'hi', 'Hi', 'hielo', 'hia', 'HIx', 'o', 'Oscar', 'hola', 'Ho', '8', '80', '11', '110', 'un',
    '\u05e9\u05dc\u05d5\u05dd', '1', ' x', 'é', 'Íñigo', 'ı', 'İ', 'apple', 'Ñ', '中文', '😀'];
  let seed = 424242;
  const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const lists = [[], ['a'], [''], ...words.map(word => ['A', word]), ...words.map(word => ['A', 'b', word]),
    ...words.map(word => ['A', word, 'c', 'd'])];
  for (let i = 0; i < 80; i++) lists.push(Array.from({ length: Math.floor(random() * 7) }, () => words[Math.floor(random() * words.length)]));
  for (const items of lists) {
    const got = JSON.stringify(listPartsModel(spec, items));
    const want = JSON.stringify(format.formatToParts(items));
    if (got !== want) unsupported(`the list ${JSON.stringify(items)} is ${want}, but the model gives ${got}`);
  }
  const middle = ([text, alternative, rule]) => [text, alternative, rule].join('\u0002');
  return { spec, resolved,
    text: ['L1', spec.two.before, middle(spec.two.middle), spec.two.after, middle(spec.start), middle(spec.middle), middle(spec.end),
      spec.last].join('\u0001') };
}

// --- Display names ------------------------------------------------------------------------------
//
// Intl.DisplayNames' `of(code)` for a code known only at run time: the name of every code of the
// type that has one, from ICU. V8 checks that the code is well formed (a RangeError otherwise) and
// looks it up as given: regions and scripts only in their canonical case (`US`, `Latn`), currencies
// in any case. A code without a name is itself (`fallback: 'code'`) or undefined.

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
export const DATE_TIME_FIELDS = ['era', 'year', 'quarter', 'month', 'weekOfYear', 'weekday', 'day', 'dayPeriod', 'hour',
  'minute', 'second', 'timeZoneName'];

function* words(length, first, rest) {
  if (!length) { yield ''; return; }
  for (const head of first) for (const tail of words(length - 1, rest, rest)) yield head + tail;
}

// The tables found so far: a program whose locale is known only at run time asks for that of every
// locale, and again each time it is compiled.
const nameTables = new Map();
// The types of codes whose case rules were checked: they are the lookup's, not a locale's.
const caseChecked = new Set();

export function displayNamesValueSpec(locales, options) {
  const key = JSON.stringify([locales ?? null, Object.entries(options ?? {}).sort(([a], [b]) => a < b ? -1 : 1)]);
  let found = nameTables.get(key);
  if (!found) nameTables.set(key, found = nameTable(locales, options));
  return { text: found.text, resolved: { ...found.resolved } };
}

function nameTable(locales, options) {
  const names = new Intl.DisplayNames(locales, options);
  const resolved = names.resolvedOptions();
  const none = new Intl.DisplayNames(locales, { ...options, fallback: 'none' });
  const { type } = resolved;
  const lower = LETTERS.toLowerCase();
  const digits = '0123456789';
  const codes = {
    region: () => [...words(2, LETTERS, LETTERS), ...words(3, digits, digits)],
    script: () => words(4, LETTERS, lower),
    currency: () => words(3, LETTERS, LETTERS),
    dateTimeField: () => DATE_TIME_FIELDS,
    // (ICU names the calendars of its data, under their BCP 47 identifiers.)
    calendar: () => [...new Set([...Intl.supportedValuesOf('calendar'), 'ethioaa', 'ethiopic-amete-alem', 'islamic', 'islamicc',
      'islamic-rgsa'])],
  }[type];
  if (!codes) unsupported(`the names of ${type} codes known only at run time are unbounded; pass a literal code or a finite union of literal codes`);
  const entries = [];
  for (const code of codes()) {
    const name = none.of(code);
    if (name !== undefined) entries.push([code, name]);
  }
  // A currency ICU knows but has no name for here: in upper case it has none, and otherwise
  // ICU's upper-cased code counts as one.
  const unnamed = new Set();
  if (type === 'currency') {
    const named = new Set(entries.map(([code]) => code));
    for (const code of [...Intl.supportedValuesOf('currency'), 'XXX']) {
      if (!named.has(code) && none.of(code.toLowerCase()) === code) unnamed.add(code);
    }
  }
  // The lookup's case rules (see above), checked on variants of the codes.
  const swap = code => [...code].map(c => c === c.toUpperCase() ? c.toLowerCase() : c.toUpperCase()).join('');
  for (const [code, name] of type === 'dateTimeField' || caseChecked.has(type) ? [] : entries) {
    for (const variant of new Set([code.toLowerCase(), code.toUpperCase(), swap(code)])) {
      if (variant === code) continue;
      const got = none.of(variant);
      const want = type === 'currency' ? name : undefined;
      if (got !== want) unsupported(`the name of ${JSON.stringify(variant)} is ${JSON.stringify(got)}, unlike that of ${JSON.stringify(code)}`);
    }
  }
  if (entries.length) caseChecked.add(type);
  const text = ['D1', type, resolved.fallback, ...entries.map(entry => entry.join('\u0002')),
    ...[...unnamed].map(code => code + '\u0002\u0003')].join('\u0001');
  return { text, resolved };
}

// --- Intl.Collator and Intl.Segmenter -----------------------------------------------------------
//
// The run-time collator and segmenters are ICU4X's (native/src/host/icu.rs), with the data
// requests and payloads src/icu-data.mjs records for each locale (scripts/icu-data.mjs). A spec
// names the settings Node.js's ICU resolves and the requests, with payloads by their index in
// native/src/host/icu_data.bin (the front end renumbers them per program). ICU4X 2.4 was checked
// against Node.js on random text (scripts/icu-check.mjs); what it does differently fails here.

// The locale without its Unicode extension, and the extension's keywords.
function splitLocale(locale) {
  const [base, extension] = locale.split(/-u-/u);
  const keywords = {};
  let key;
  for (const part of (extension ?? '').split('-').filter(Boolean)) {
    if (part.length === 2) keywords[key = part] = '';
    else if (key) keywords[key] = keywords[key] ? keywords[key] + '-' + part : part;
  }
  return { base, keywords };
}

// The languages whose collation moves the conjunct ksha, which ICU4X does not do (measured over
// every string of one or two letters, with and without a virama, in each Brahmic script:
// scripts/icu-check.mjs).
const KSHA_TAILORED = new Set(['as', 'kok', 'mr', 'or']);

// Strings whose order shows a collation's tailoring: letters, digraphs and Han characters.
let collationProbe;
function probeStrings() {
  if (collationProbe) return collationProbe;
  const out = ['aa', 'ae', 'ch', 'cs', 'dz', 'dzs', 'gy', 'll', 'ly', 'ng', 'nj', 'ny', 'oe', 'rr', 'sz', 'ty', 'ue', 'zs', 'co-op', 'coop'];
  const range = (from, to, step = 1) => {
    for (let code = from; code <= to; code += step) out.push(String.fromCodePoint(code));
  };
  range(0x20, 0x24f);
  range(0x370, 0x6ff);
  range(0x900, 0x11ff);
  range(0x1780, 0x17ff);
  range(0x3040, 0x30ff);
  range(0x3105, 0x312f);
  range(0x4e00, 0x9fff, 7);
  range(0xac00, 0xd7a3, 97);
  return collationProbe = out;
}

// The locale whose ICU4X data collates as Node.js's collator of `base` does: `base` itself, or
// for a locale without data of its own (zh-TW, sr-RS), its language (and script) where Node.js
// orders the probe strings alike.
const dataLocales = new Map();
function collationLocale(base, collation) {
  if (COLLATION[base]?.[collation] !== undefined) return base;
  const key = base + '|' + collation;
  if (!dataLocales.has(key)) {
    const { language, script } = new Intl.Locale(base).maximize();
    const extension = collation ? `-u-co-${collation}` : '';
    const order = tag => [...probeStrings()].sort(new Intl.Collator(tag + extension).compare).join('\u0000');
    const wanted = order(base);
    dataLocales.set(key, [`${language}-${script}`, language].find(candidate =>
      COLLATION[candidate]?.[collation] !== undefined && order(candidate) === wanted));
  }
  return dataLocales.get(key);
}

// `new Intl.Collator(locales, options)` (and `localeCompare(that, locales, options)`).
export function collatorSpec(locales, options) {
  const resolved = new Intl.Collator(locales, options).resolvedOptions();
  if (resolved.usage === 'search') {
    unsupported('usage: \'search\' is not supported: ICU4X orders Hangul jamo differently from Node.js\'s ICU in search collation');
  }
  if (resolved.ignorePunctuation) {
    unsupported('ignorePunctuation (the default for Thai) is not supported: ICU4X ignores a punctuation or space character before a spacing combining mark, which Node.js\'s ICU does not');
  }
  const { base, keywords } = splitLocale(resolved.locale);
  if (KSHA_TAILORED.has(new Intl.Locale(base).language)) {
    unsupported('ICU4X does not apply this language\'s tailoring of the conjunct ksha (क्ष, ক্ষ, କ୍ଷ), '
      + 'which Node.js\'s ICU sorts after the other consonant clusters; ICU4X leaves it where the root collation puts it');
  }
  if (keywords.va === 'posix' || resolved.locale.includes('-va-posix')) {
    unsupported('the POSIX collation of en-US-u-va-posix is not supported: ICU4X has no data for it');
  }
  const collation = keywords.co ?? '';
  if (collation === 'emoji') unsupported('the emoji collation is not supported: ICU4X orders emoji sequences differently from Node.js\'s ICU');
  const data = collationLocale(base, collation);
  if (data === undefined) unsupported(`there is no collation data for ${resolved.locale}`);
  const text = [data, collation, resolved.caseFirst, resolved.sensitivity, resolved.numeric ? 1 : 0, COLLATION[data][collation]].join('|');
  return { text, resolved };
}

// `new Intl.Segmenter(locales, options)`. Word segmentation runs ICU4C's own rules and
// dictionaries (native/src/host/icu.rs, `word`), with the POSIX rules where Node.js uses them
// (ICU's en_US_POSIX, which keeps `a.b` apart): `word|locale|posix` with no data requests.
export function segmenterSpec(locales, options) {
  const resolved = new Intl.Segmenter(locales, options).resolvedOptions();
  const { base } = splitLocale(resolved.locale);
  if (resolved.granularity === 'word') {
    const posix = new Intl.Segmenter(resolved.locale, { granularity: 'word' }).segment('a.b').containing(0).segment === 'a';
    // (The locale of a grapheme or word segmenter's spec is not read.)
    return { text: ['word', 'und', posix ? 'posix' : ''].join('|'), resolved };
  }
  if (resolved.granularity === 'grapheme') return { text: ['grapheme', 'und', GRAPHEME].join('|'), resolved };
  const tailoring = SENTENCE_TAILORING[new Intl.Locale(base).language];
  const requests = tailoring === undefined ? SENTENCE : `${SENTENCE};11,*,,${tailoring}`;
  return { text: ['sentence', base, requests].join('|'), resolved };
}
