// Compiles an ECMAScript regular expression literal into the program the Rust runtime
// (native/src/regex.rs) interprets. Every single-character atom becomes an exact set of code
// points (code units without the `u` flag), with `i` case closure and `\p{..}` properties
// computed here by Node's own regular expression engine, so the runtime needs no Unicode data.
// Anything outside the supported grammar fails closed with a message.

const BMP = 0xffff;
const MAX = 0x10ffff;

class RegexError extends Error {}
const unsupported = message => { throw new RegexError(message); };

// ---------------------------------------------------------------------------------------------
// Range sets: sorted, disjoint, non-adjacent [low, high] pairs.

function normalize(ranges) {
  const sorted = ranges.filter(([low, high]) => low <= high).sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const [low, high] of sorted) {
    const last = out.at(-1);
    if (last && low <= last[1] + 1) last[1] = Math.max(last[1], high);
    else out.push([low, high]);
  }
  return out;
}
const union = (...sets) => normalize(sets.flat().map(range => [...range]));
function complement(set, max) {
  const out = [];
  let next = 0;
  for (const [low, high] of set) {
    if (low > next) out.push([next, low - 1]);
    next = high + 1;
  }
  if (next <= max) out.push([next, max]);
  return out;
}
const has = (set, value) => set.some(([low, high]) => low <= value && value <= high);

const DIGITS = [[0x30, 0x39]];
const WORD = [[0x30, 0x39], [0x41, 0x5a], [0x5f, 0x5f], [0x61, 0x7a]];
const SPACE = normalize([[0x09, 0x0d], [0x20, 0x20], [0xa0, 0xa0], [0x1680, 0x1680], [0x2000, 0x200a],
  [0x2028, 0x2029], [0x202f, 0x202f], [0x205f, 0x205f], [0x3000, 0x3000], [0xfeff, 0xfeff]]);
const LINE_TERMINATORS = [[0x0a, 0x0a], [0x0d, 0x0d], [0x2028, 0x2029]];

// ---------------------------------------------------------------------------------------------
// Case closure: the characters that match a set under the `i` flag. Two characters match each
// other exactly when they canonicalize alike; classes of such characters come from Node.

const caseClasses = new Map();
function classesFor(unicode) {
  const key = unicode ? 'u' : '';
  if (caseClasses.has(key)) return caseClasses.get(key);
  const parent = new Map();
  const find = value => {
    let root = value;
    while (parent.has(root) && parent.get(root) !== root) root = parent.get(root);
    return root;
  };
  const join = (a, b) => {
    const [ra, rb] = [find(a), find(b)];
    if (ra !== rb) parent.set(Math.max(ra, rb), Math.min(ra, rb));
    if (!parent.has(Math.min(ra, rb))) parent.set(Math.min(ra, rb), Math.min(ra, rb));
  };
  const limit = unicode ? MAX : BMP;
  for (let code = 0; code <= limit; code++) {
    if (code >= 0xd800 && code <= 0xdfff && unicode) continue;
    const char = String.fromCodePoint(code);
    const candidates = new Set([char.toUpperCase(), char.toLowerCase(), char.toUpperCase().toLowerCase()]);
    candidates.delete(char);
    for (const candidate of candidates) {
      const other = candidate.codePointAt(0);
      if (String.fromCodePoint(other) !== candidate || (!unicode && other > BMP)) continue;
      // Node decides whether the two match each other: exactly the engine's canonicalization.
      const escaped = unicode ? '\\u{' + code.toString(16) + '}' : '\\u' + code.toString(16).padStart(4, '0');
      if (new RegExp('^' + escaped + '$', unicode ? 'ui' : 'i').test(candidate)) join(code, other);
    }
  }
  const members = new Map();
  for (const code of parent.keys()) {
    const root = find(code);
    if (!members.has(root)) members.set(root, []);
    members.get(root).push(code);
  }
  const classes = [...members.values()].filter(list => list.length > 1);
  caseClasses.set(key, classes);
  return classes;
}

function closure(set, unicode) {
  const extra = [];
  for (const members of classesFor(unicode)) {
    if (members.some(code => has(set, code))) for (const code of members) extra.push([code, code]);
  }
  return union(set, extra);
}

// ---------------------------------------------------------------------------------------------
// Unicode property escapes, enumerated with Node over every code point.

const properties = new Map();
function property(name) {
  if (properties.has(name)) return properties.get(name);
  let probe;
  try {
    probe = new RegExp('^\\p{' + name + '}$', 'u');
  } catch {
    unsupported('unknown Unicode property \\p{' + name + '}');
  }
  const ranges = [];
  let start = -1;
  for (let code = 0; code <= MAX + 1; code++) {
    const inside = code <= MAX && probe.test(String.fromCodePoint(code));
    if (inside && start < 0) start = code;
    if (!inside && start >= 0) {
      ranges.push([start, code - 1]);
      start = -1;
    }
  }
  properties.set(name, ranges);
  return ranges;
}

// ---------------------------------------------------------------------------------------------
// Parser.

const SYNTAX = new Set('^$\\.*+?()[]{}|/');

export function compileRegex(pattern, flags) {
  for (const flag of flags) {
    if (!'dgimsuy'.includes(flag)) unsupported(`regular expression flag ${flag} is unsupported`);
  }
  let compiled;
  try {
    compiled = new RegExp(pattern, flags);
  } catch (error) {
    unsupported('invalid regular expression: ' + error.message);
  }
  const unicode = flags.includes('u');
  const ignoreCase = flags.includes('i');
  const dotAll = flags.includes('s');
  const max = unicode ? MAX : BMP;
  // Code points with `u`, code units without.
  const chars = unicode ? [...pattern].map(char => char.codePointAt(0)) : [...Array(pattern.length).keys()].map(i => pattern.charCodeAt(i));
  let pos = 0;
  let groups = 0;
  const names = [];
  const backReferences = [];
  const peek = (offset = 0) => chars[pos + offset];
  const is = (char, offset = 0) => peek(offset) === char.charCodeAt(0);
  const eat = char => {
    if (!is(char)) return false;
    pos++;
    return true;
  };
  const expect = char => {
    if (!eat(char)) unsupported(`expected ${char} in regular expression`);
  };
  const isDigit = code => code >= 0x30 && code <= 0x39;
  const isHex = code => code !== undefined && /[0-9a-fA-F]/u.test(String.fromCodePoint(code));
  const atomSet = set => {
    const cased = ignoreCase ? closure(set, unicode) : set;
    return { t: 'set', ranges: cased };
  };

  function hex(count) {
    let value = 0;
    for (let i = 0; i < count; i++) {
      if (!isHex(peek())) unsupported('malformed hexadecimal escape');
      value = value * 16 + parseInt(String.fromCodePoint(chars[pos++]), 16);
    }
    return value;
  }

  // A character escape after the backslash, as one code point (or unit).
  function characterEscape(inClass) {
    const code = chars[pos++];
    const char = String.fromCodePoint(code);
    switch (char) {
      case 'f': return 0x0c;
      case 'n': return 0x0a;
      case 'r': return 0x0d;
      case 't': return 0x09;
      case 'v': return 0x0b;
      case 'b':
        if (inClass) return 0x08;
        break;
      case '0':
        if (isDigit(peek())) unsupported('octal escapes are unsupported');
        return 0;
      case 'c': {
        const letter = peek();
        if (letter === undefined || !/[A-Za-z]/u.test(String.fromCodePoint(letter))) unsupported('unsupported \\c escape');
        pos++;
        return letter % 32;
      }
      case 'x': return hex(2);
      case 'u': {
        if (unicode && eat('{')) {
          let value = 0;
          let digits = 0;
          while (!is('}')) {
            if (!isHex(peek())) unsupported('malformed \\u{} escape');
            value = value * 16 + parseInt(String.fromCodePoint(chars[pos++]), 16);
            digits++;
          }
          pos++;
          if (!digits || value > MAX) unsupported('malformed \\u{} escape');
          return value;
        }
        const value = hex(4);
        // With `u`, an escaped surrogate pair is one code point.
        if (unicode && value >= 0xd800 && value <= 0xdbff && is('\\') && is('u', 1)) {
          const saved = pos;
          pos += 2;
          if ([0, 1, 2, 3].every(i => isHex(peek(i)))) {
            const low = hex(4);
            if (low >= 0xdc00 && low <= 0xdfff) return 0x10000 + ((value - 0xd800) << 10) + (low - 0xdc00);
          }
          pos = saved;
        }
        return value;
      }
      default:
        break;
    }
    // An escaped non-alphanumeric character means itself (Node already rejected the ones `u`
    // forbids); escaped letters and digits are Annex B leniency, refused.
    if (SYNTAX.has(char) || !/[A-Za-z0-9_]/u.test(char)) return code;
    unsupported(`unsupported escape \\${char}`);
  }

  // \d \D \s \S \w \W \p{..} \P{..} as a raw (not yet case-closed) set, or undefined.
  function classEscape() {
    const char = String.fromCodePoint(peek());
    const word = () => (unicode && ignoreCase ? closure(WORD, true) : WORD);
    const sets = { d: () => DIGITS, s: () => SPACE, w: word };
    const lower = char.toLowerCase();
    if (sets[lower] && 'dswDSW'.includes(char)) {
      pos++;
      const set = sets[lower]();
      return char === lower ? set : complement(set, max);
    }
    if ((char === 'p' || char === 'P') && unicode) {
      pos++;
      expect('{');
      let name = '';
      while (!is('}')) {
        if (peek() === undefined) unsupported('unterminated \\p{}');
        name += String.fromCodePoint(chars[pos++]);
      }
      pos++;
      const set = property(name);
      return char === 'p' ? set : complement(set, max);
    }
    return undefined;
  }

  function classAtom() {
    if (eat('\\')) {
      const set = classEscape();
      if (set) return { set };
      return { code: characterEscape(true) };
    }
    if (peek() === undefined) unsupported('unterminated character class');
    return { code: chars[pos++] };
  }

  function characterClass() {
    const negate = eat('^');
    let set = [];
    while (!is(']')) {
      const first = classAtom();
      if (is('-') && !is(']', 1) && peek(1) !== undefined) {
        pos++;
        const second = classAtom();
        if (first.set || second.set) unsupported('a class escape cannot bound a character range');
        if (first.code > second.code) unsupported('character class range out of order');
        set.push([first.code, second.code]);
      } else {
        set = set.concat(first.set ?? [[first.code, first.code]]);
      }
    }
    pos++;
    set = normalize(set);
    // A negated class rejects every character that canonicalizes like a member.
    if (ignoreCase) set = closure(set, unicode);
    return { t: 'set', ranges: negate ? complement(set, max) : set };
  }

  function quantifier() {
    let min;
    let max;
    if (eat('*')) [min, max] = [0, Infinity];
    else if (eat('+')) [min, max] = [1, Infinity];
    else if (eat('?')) [min, max] = [0, 1];
    else if (is('{')) {
      const saved = pos;
      pos++;
      const number = () => {
        let text = '';
        while (isDigit(peek())) text += String.fromCodePoint(chars[pos++]);
        return text;
      };
      const low = number();
      let high = low;
      if (eat(',')) high = number() || 'inf';
      if (!low || !eat('}')) {
        if (unicode) unsupported('malformed quantifier');
        pos = saved;
        return undefined;
      }
      [min, max] = [Number(low), high === 'inf' ? Infinity : Number(high)];
      if (min > 1e9 || (max !== Infinity && max > 1e9)) unsupported('quantifier bound is too large');
    } else {
      return undefined;
    }
    return { min, max, greedy: !eat('?') };
  }

  function atom() {
    const code = peek();
    if (eat('.')) {
      const all = [[0, max]];
      return { t: 'set', ranges: dotAll ? all : complement(LINE_TERMINATORS, max) };
    }
    if (eat('(')) {
      if (eat('?')) {
        if (eat(':')) {
          const body = disjunction();
          expect(')');
          return body;
        }
        if (is('<') && !is('=', 1) && !is('!', 1)) {
          pos++;
          let name = '';
          while (!is('>')) {
            if (peek() === undefined) unsupported('unterminated group name');
            name += String.fromCodePoint(chars[pos++]);
          }
          pos++;
          if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/u.test(name)) unsupported('unsupported group name ' + name);
          if (names.some(([existing]) => existing === name)) unsupported('duplicate group name ' + name);
          const index = ++groups;
          names.push([name, index]);
          const body = disjunction();
          expect(')');
          return { t: 'group', index, body };
        }
        unsupported('unsupported group syntax');
      }
      const index = ++groups;
      const body = disjunction();
      expect(')');
      return { t: 'group', index, body };
    }
    if (eat('[')) return characterClass();
    if (eat('\\')) {
      if (isDigit(peek()) && peek() !== 0x30) {
        let text = '';
        while (isDigit(peek())) text += String.fromCodePoint(chars[pos++]);
        const node = { t: 'backref', index: Number(text) };
        backReferences.push(node);
        return node;
      }
      if (is('k') && (unicode || names.length || /\(\?<[A-Za-z_$]/u.test(pattern))) {
        pos++;
        expect('<');
        let name = '';
        while (!is('>')) {
          if (peek() === undefined) unsupported('unterminated \\k<name>');
          name += String.fromCodePoint(chars[pos++]);
        }
        pos++;
        const node = { t: 'backref', name };
        backReferences.push(node);
        return node;
      }
      const set = classEscape();
      if (set) return atomSet(set);
      const value = characterEscape(false);
      return atomSet([[value, value]]);
    }
    if (code === undefined) unsupported('unexpected end of regular expression');
    const char = String.fromCodePoint(code);
    if ('*+?'.includes(char)) unsupported('nothing to repeat');
    if (char === '{' && unicode) unsupported('lone quantifier brace');
    if ((char === ')' || char === '|')) unsupported('unexpected ' + char);
    pos++;
    return atomSet([[code, code]]);
  }

  function term() {
    if (eat('^')) return { t: 'start' };
    if (eat('$')) return { t: 'end' };
    if (is('\\') && (is('b', 1) || is('B', 1))) {
      const negate = is('B', 1);
      pos += 2;
      return { t: 'wordb', negate };
    }
    if (is('(') && is('?', 1) && (is('=', 2) || is('!', 2) || (is('<', 2) && (is('=', 3) || is('!', 3))))) {
      pos += 2;
      const ahead = !eat('<');
      const negate = is('!');
      pos++;
      const body = disjunction();
      expect(')');
      const node = { t: 'look', ahead, negate, body };
      if (['*', '+', '?', '{'].some(char => is(char))) unsupported('quantified lookaround is unsupported');
      return node;
    }
    const first = groups;
    const body = atom();
    const quantified = quantifier();
    if (!quantified) return body;
    if (body.t === 'start' || body.t === 'end') unsupported('nothing to repeat');
    return { t: 'repeat', ...quantified, first: first + 1, count: groups - first, body };
  }

  function alternative() {
    const items = [];
    while (peek() !== undefined && !is('|') && !is(')')) items.push(term());
    return items.length === 1 ? items[0] : { t: 'seq', items };
  }

  function disjunction() {
    const items = [alternative()];
    while (eat('|')) items.push(alternative());
    return items.length === 1 ? items[0] : { t: 'alt', items };
  }

  const node = disjunction();
  if (pos !== chars.length) unsupported('unexpected ) in regular expression');
  for (const reference of backReferences) {
    if (reference.name !== undefined) {
      const found = names.find(([name]) => name === reference.name);
      if (!found) unsupported('unknown group name ' + reference.name);
      reference.index = found[1];
      delete reference.name;
    }
    if (reference.index > groups) unsupported('back reference to a missing group (an octal escape in Annex B)');
    if (ignoreCase) unsupported('case-insensitive back references are unsupported');
  }
  return {
    // `source` as V8 escapes it, in UTF-16 code units, and the flags in canonical order.
    source: Array.from({ length: compiled.source.length }, (_, i) => compiled.source.charCodeAt(i)),
    flags: compiled.flags,
    global: flags.includes('g'),
    sticky: flags.includes('y'),
    unicode,
    multiline: flags.includes('m'),
    extraWord: unicode && ignoreCase,
    groups,
    names,
    node,
  };
}

// Capture groups that take part in every successful match (outside optional repeats,
// alternatives and negative lookarounds): `split` can splice them in as strings.
export function alwaysCaptured(program) {
  const always = new Set();
  (function walk(node, certain) {
    switch (node.t) {
      case 'group':
        if (certain) always.add(node.index);
        return walk(node.body, certain);
      case 'seq': return node.items.forEach(item => walk(item, certain));
      case 'alt': return node.items.forEach(item => walk(item, certain && node.items.length === 1));
      case 'repeat': return walk(node.body, certain && node.min > 0);
      case 'look': return walk(node.body, certain && !node.negate);
      default:
    }
  })(program.node, true);
  return always;
}

export { RegexError };
