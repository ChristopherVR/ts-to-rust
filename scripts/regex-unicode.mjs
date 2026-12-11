// Generates native/src/regex_unicode.rs: the Unicode data regular expressions compiled at run
// time need (case-insensitive equivalence classes and the sets of every `\p{..}` property
// value), computed with this Node's own regular expression engine so that patterns compiled at
// run time match exactly as Node does. Run with the Node version the compiler targets:
//
//   node scripts/regex-unicode.mjs
//
// The property spellings below are every name and value alias V8 accepts in `\p{..}` (checked
// against Node when the script runs: a spelling Node rejects stops the script).
import { writeFileSync } from 'node:fs';

const MAX = 0x10ffff;
const BINARY = [
  ['AHex', 'ASCII_Hex_Digit'],
  ['Alpha', 'Alphabetic'],
  ['Bidi_Control'],
  ['Bidi_Mirrored'],
  ['Cased'],
  ['CI', 'Case_Ignorable'],
  ['CWCF', 'Changes_When_Casefolded'],
  ['CWCM', 'Changes_When_Casemapped'],
  ['CWL', 'Changes_When_Lowercased'],
  ['CWKCF', 'Changes_When_NFKC_Casefolded'],
  ['CWT', 'Changes_When_Titlecased'],
  ['CWU', 'Changes_When_Uppercased'],
  ['Dash'],
  ['DI', 'Default_Ignorable_Code_Point'],
  ['Dep', 'Deprecated'],
  ['Dia', 'Diacritic'],
  ['EBase', 'Emoji_Modifier_Base'],
  ['EComp', 'Emoji_Component'],
  ['EMod', 'Emoji_Modifier'],
  ['Emoji'],
  ['EPres', 'Emoji_Presentation'],
  ['Ext', 'Extender'],
  ['ExtPict', 'Extended_Pictographic'],
  ['Grapheme_Base'],
  ['Grapheme_Extend'],
  ['Hex', 'Hex_Digit'],
  ['IDC', 'ID_Continue'],
  ['Ideo', 'Ideographic'],
  ['IDS', 'ID_Start'],
  ['IDSB', 'IDS_Binary_Operator'],
  ['IDST', 'IDS_Trinary_Operator'],
  ['Join_Control'],
  ['LOE', 'Logical_Order_Exception'],
  ['Lower', 'Lowercase'],
  ['Math'],
  ['NChar', 'Noncharacter_Code_Point'],
  ['Pattern_Syntax'],
  ['Pattern_White_Space'],
  ['QMark', 'Quotation_Mark'],
  ['Radical'],
  ['RI', 'Regional_Indicator'],
  ['SD', 'Soft_Dotted'],
  ['STerm', 'Sentence_Terminal'],
  ['WSpace', 'White_Space', 'space'],
  ['Term', 'Terminal_Punctuation'],
  ['UIdeo', 'Unified_Ideograph'],
  ['Upper', 'Uppercase'],
  ['VS', 'Variation_Selector'],
  ['XIDC', 'XID_Continue'],
  ['XIDS', 'XID_Start'],
  ['ASCII'],
  ['Any'],
  ['Assigned'],
];
const GENERAL_CATEGORY = [
  ['C', 'Other'],
  ['Cased_Letter', 'LC'],
  ['Cc', 'Control', 'cntrl'],
  ['Cf', 'Format'],
  ['Close_Punctuation', 'Pe'],
  ['Cn', 'Unassigned'],
  ['Co', 'Private_Use'],
  ['Combining_Mark', 'M', 'Mark'],
  ['Connector_Punctuation', 'Pc'],
  ['Cs', 'Surrogate'],
  ['Currency_Symbol', 'Sc'],
  ['Dash_Punctuation', 'Pd'],
  ['Decimal_Number', 'Nd', 'digit'],
  ['Enclosing_Mark', 'Me'],
  ['Final_Punctuation', 'Pf'],
  ['Initial_Punctuation', 'Pi'],
  ['L', 'Letter'],
  ['Letter_Number', 'Nl'],
  ['Line_Separator', 'Zl'],
  ['Ll', 'Lowercase_Letter'],
  ['Lm', 'Modifier_Letter'],
  ['Lo', 'Other_Letter'],
  ['Lt', 'Titlecase_Letter'],
  ['Lu', 'Uppercase_Letter'],
  ['Math_Symbol', 'Sm'],
  ['Mc', 'Spacing_Mark'],
  ['Mn', 'Nonspacing_Mark'],
  ['Modifier_Symbol', 'Sk'],
  ['N', 'Number'],
  ['No', 'Other_Number'],
  ['Open_Punctuation', 'Ps'],
  ['Other_Punctuation', 'Po'],
  ['Other_Symbol', 'So'],
  ['P', 'Punctuation', 'punct'],
  ['Paragraph_Separator', 'Zp'],
  ['S', 'Symbol'],
  ['Separator', 'Z'],
  ['Space_Separator', 'Zs'],
];
const SCRIPT = [
  ['Adlam', 'Adlm'],
  ['Aghb', 'Caucasian_Albanian'],
  ['Ahom'],
  ['Anatolian_Hieroglyphs', 'Hluw'],
  ['Arab', 'Arabic'],
  ['Armenian', 'Armn'],
  ['Armi', 'Imperial_Aramaic'],
  ['Avestan', 'Avst'],
  ['Bali', 'Balinese'],
  ['Bamu', 'Bamum'],
  ['Bass', 'Bassa_Vah'],
  ['Batak', 'Batk'],
  ['Beng', 'Bengali'],
  ['Bhaiksuki', 'Bhks'],
  ['Bopo', 'Bopomofo'],
  ['Brah', 'Brahmi'],
  ['Brai', 'Braille'],
  ['Bugi', 'Buginese'],
  ['Buhd', 'Buhid'],
  ['Cakm', 'Chakma'],
  ['Canadian_Aboriginal', 'Cans'],
  ['Cari', 'Carian'],
  ['Cham'],
  ['Cher', 'Cherokee'],
  ['Chorasmian', 'Chrs'],
  ['Common', 'Zyyy'],
  ['Copt', 'Coptic', 'Qaac'],
  ['Cpmn', 'Cypro_Minoan'],
  ['Cprt', 'Cypriot'],
  ['Cuneiform', 'Xsux'],
  ['Cyrillic', 'Cyrl'],
  ['Deseret', 'Dsrt'],
  ['Deva', 'Devanagari'],
  ['Diak', 'Dives_Akuru'],
  ['Dogr', 'Dogra'],
  ['Dupl', 'Duployan'],
  ['Egyp', 'Egyptian_Hieroglyphs'],
  ['Elba', 'Elbasan'],
  ['Elym', 'Elymaic'],
  ['Ethi', 'Ethiopic'],
  ['Gara', 'Garay'],
  ['Geor', 'Georgian'],
  ['Glag', 'Glagolitic'],
  ['Gong', 'Gunjala_Gondi'],
  ['Gonm', 'Masaram_Gondi'],
  ['Goth', 'Gothic'],
  ['Gran', 'Grantha'],
  ['Greek', 'Grek'],
  ['Gujarati', 'Gujr'],
  ['Gukh', 'Gurung_Khema'],
  ['Gurmukhi', 'Guru'],
  ['Han', 'Hani'],
  ['Hang', 'Hangul'],
  ['Hanifi_Rohingya', 'Rohg'],
  ['Hano', 'Hanunoo'],
  ['Hatr', 'Hatran'],
  ['Hebr', 'Hebrew'],
  ['Hira', 'Hiragana'],
  ['Hmng', 'Pahawh_Hmong'],
  ['Hmnp', 'Nyiakeng_Puachue_Hmong'],
  ['Hung', 'Old_Hungarian'],
  ['Inherited', 'Qaai', 'Zinh'],
  ['Inscriptional_Pahlavi', 'Phli'],
  ['Inscriptional_Parthian', 'Prti'],
  ['Ital', 'Old_Italic'],
  ['Java', 'Javanese'],
  ['Kaithi', 'Kthi'],
  ['Kali', 'Kayah_Li'],
  ['Kana', 'Katakana'],
  ['Kannada', 'Knda'],
  ['Kawi'],
  ['Khar', 'Kharoshthi'],
  ['Khitan_Small_Script', 'Kits'],
  ['Khmer', 'Khmr'],
  ['Khoj', 'Khojki'],
  ['Khudawadi', 'Sind'],
  ['Kirat_Rai', 'Krai'],
  ['Lana', 'Tai_Tham'],
  ['Lao', 'Laoo'],
  ['Latin', 'Latn'],
  ['Lepc', 'Lepcha'],
  ['Limb', 'Limbu'],
  ['Lina', 'Linear_A'],
  ['Linb', 'Linear_B'],
  ['Lisu'],
  ['Lyci', 'Lycian'],
  ['Lydi', 'Lydian'],
  ['Mahajani', 'Mahj'],
  ['Maka', 'Makasar'],
  ['Malayalam', 'Mlym'],
  ['Mand', 'Mandaic'],
  ['Mani', 'Manichaean'],
  ['Marc', 'Marchen'],
  ['Medefaidrin', 'Medf'],
  ['Meetei_Mayek', 'Mtei'],
  ['Mend', 'Mende_Kikakui'],
  ['Merc', 'Meroitic_Cursive'],
  ['Mero', 'Meroitic_Hieroglyphs'],
  ['Miao', 'Plrd'],
  ['Modi'],
  ['Mong', 'Mongolian'],
  ['Mro', 'Mroo'],
  ['Mult', 'Multani'],
  ['Myanmar', 'Mymr'],
  ['Nabataean', 'Nbat'],
  ['Nag_Mundari', 'Nagm'],
  ['Nand', 'Nandinagari'],
  ['Narb', 'Old_North_Arabian'],
  ['Newa'],
  ['New_Tai_Lue', 'Talu'],
  ['Nko', 'Nkoo'],
  ['Nshu', 'Nushu'],
  ['Ogam', 'Ogham'],
  ['Ol_Chiki', 'Olck'],
  ['Old_Permic', 'Perm'],
  ['Old_Persian', 'Xpeo'],
  ['Old_Sogdian', 'Sogo'],
  ['Old_South_Arabian', 'Sarb'],
  ['Old_Turkic', 'Orkh'],
  ['Old_Uyghur', 'Ougr'],
  ['Ol_Onal', 'Onao'],
  ['Oriya', 'Orya'],
  ['Osage', 'Osge'],
  ['Osma', 'Osmanya'],
  ['Palm', 'Palmyrene'],
  ['Pau_Cin_Hau', 'Pauc'],
  ['Phag', 'Phags_Pa'],
  ['Phlp', 'Psalter_Pahlavi'],
  ['Phnx', 'Phoenician'],
  ['Rejang', 'Rjng'],
  ['Runic', 'Runr'],
  ['Samaritan', 'Samr'],
  ['Saur', 'Saurashtra'],
  ['Sgnw', 'SignWriting'],
  ['Sharada', 'Shrd'],
  ['Shavian', 'Shaw'],
  ['Sidd', 'Siddham'],
  ['Sinh', 'Sinhala'],
  ['Sogd', 'Sogdian'],
  ['Sora', 'Sora_Sompeng'],
  ['Soyo', 'Soyombo'],
  ['Sund', 'Sundanese'],
  ['Sunu', 'Sunuwar'],
  ['Sylo', 'Syloti_Nagri'],
  ['Syrc', 'Syriac'],
  ['Tagalog', 'Tglg'],
  ['Tagb', 'Tagbanwa'],
  ['Tai_Le', 'Tale'],
  ['Tai_Viet', 'Tavt'],
  ['Takr', 'Takri'],
  ['Tamil', 'Taml'],
  ['Tang', 'Tangut'],
  ['Tangsa', 'Tnsa'],
  ['Telu', 'Telugu'],
  ['Tfng', 'Tifinagh'],
  ['Thaa', 'Thaana'],
  ['Thai'],
  ['Tibetan', 'Tibt'],
  ['Tirh', 'Tirhuta'],
  ['Todhri', 'Todr'],
  ['Toto'],
  ['Tulu_Tigalari', 'Tutg'],
  ['Ugar', 'Ugaritic'],
  ['Unknown', 'Zzzz'],
  ['Vai', 'Vaii'],
  ['Vith', 'Vithkuqi'],
  ['Wancho', 'Wcho'],
  ['Wara', 'Warang_Citi'],
  ['Yezi', 'Yezidi'],
  ['Yi', 'Yiii'],
  ['Zanabazar_Square', 'Zanb'],
  ['Beria_Erfe', 'Berf'],
  ['Sidetic', 'Sidt'],
  ['Tai_Yo', 'Tayo'],
  ['Tolong_Siki', 'Tols'],
];

const accepts = source => {
  try {
    new RegExp(source, 'u');
    return true;
  } catch {
    return false;
  }
};

// The code points of `\p{body}` as sorted, disjoint ranges.
function ranges(body) {
  if (!accepts(`\\p{${body}}`)) throw new Error(`Node rejects \\p{${body}}`);
  const probe = new RegExp(`^\\p{${body}}$`, 'u');
  const out = [];
  let start = -1;
  for (let code = 0; code <= MAX + 1; code++) {
    const inside = code <= MAX && probe.test(String.fromCodePoint(code));
    if (inside && start < 0) start = code;
    if (!inside && start >= 0) {
      out.push([start, code - 1]);
      start = -1;
    }
  }
  return out;
}

// Case-insensitive equivalence classes: two characters match each other under `i` exactly
// when they canonicalize alike (see src/regex.mjs, which computes the same classes).
function caseClasses(unicode) {
  const limit = unicode ? MAX : 0xffff;
  const parent = new Map();
  const find = value => {
    while (parent.has(value) && parent.get(value) !== value) value = parent.get(value);
    return value;
  };
  for (let code = 0; code <= limit; code++) {
    if (unicode && code >= 0xd800 && code <= 0xdfff) continue;
    const char = String.fromCodePoint(code);
    for (const candidate of new Set([char.toUpperCase(), char.toLowerCase(), char.toUpperCase().toLowerCase()])) {
      const other = candidate.codePointAt(0);
      if (candidate === char || String.fromCodePoint(other) !== candidate || (!unicode && other > 0xffff)) continue;
      const escaped = unicode ? `\\u{${code.toString(16)}}` : `\\u${code.toString(16).padStart(4, '0')}`;
      if (!new RegExp(`^${escaped}$`, unicode ? 'ui' : 'i').test(candidate)) continue;
      const [a, b] = [find(code), find(other)];
      if (a === b) continue;
      parent.set(Math.max(a, b), Math.min(a, b));
      if (!parent.has(Math.min(a, b))) parent.set(Math.min(a, b), Math.min(a, b));
    }
  }
  const members = new Map();
  for (const code of parent.keys()) {
    const root = find(code);
    if (!members.has(root)) members.set(root, []);
    members.get(root).push(code);
  }
  return [...members.values()].filter(list => list.length > 1).map(list => list.sort((a, b) => a - b))
    .sort((a, b) => a[0] - b[0]);
}

// With the `v` flag, V8 keeps a single character of `\q{..}` as its simple case folding (the
// one member of its class that it matches under `i`): each class's index of that member.
function caseFolds(classes) {
  return classes.map(members => {
    const folds = new Set(members.map(code => {
      const probe = new RegExp(`^[\\q{\\u{${code.toString(16)}}}]$`, 'vi');
      const matched = members.filter(other => probe.test(String.fromCodePoint(other)));
      if (matched.length !== 1) throw new Error(`\\q{${code.toString(16)}} matches ${matched.length} members`);
      return matched[0];
    }));
    if (folds.size !== 1) throw new Error(`case class of ${members[0].toString(16)} folds to several members`);
    return members.indexOf([...folds][0]);
  });
}

const sets = [];
const setIds = new Map();
function setId(list) {
  const key = list.join();
  if (!setIds.has(key)) {
    setIds.set(key, sets.length);
    sets.push(list);
  }
  return setIds.get(key);
}

// Each table maps a spelling to the index of its set, sorted by spelling for binary search.
function table(groups, prefix) {
  const entries = [];
  for (const spellings of groups) {
    const id = setId(ranges(prefix + spellings[0]));
    for (const spelling of spellings) {
      if (!accepts(`\\p{${prefix}${spelling}}`)) throw new Error(`Node rejects \\p{${prefix}${spelling}}`);
      entries.push([spelling, id]);
    }
  }
  return entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

// Numbers as base-32 digits, least significant first, in characters a Rust string literal holds
// without escapes: the alphabet's second half marks a digit that more digits follow.
const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVabcdefghijklmnopqrstuvwxyz!#$%&()*+,-./:;<=>?@[]^_`{|}~ '.slice(0, 64);
function encode(numbers) {
  let out = '';
  for (let value of numbers) {
    if (!Number.isInteger(value) || value < 0) throw new Error('cannot encode ' + value);
    while (value >= 32) {
      out += DIGITS[32 + (value % 32)];
      value = Math.floor(value / 32);
    }
    out += DIGITS[value];
  }
  return out;
}
// A range set: the first low bound, then each range's length and the gap to the next one.
const encodeSet = list => encode(list.flatMap(([low, high], index) => [index ? low - list[index - 1][1] - 2 : low, high - low]));
// Case classes: each class's size, first member and the gaps between its members.
const encodeClasses = list => encode(list.flatMap(members => [members.length, members[0],
  ...members.slice(1).map((code, index) => code - members[index] - 1)]));
const names = entries => entries.map(([name, id]) => `(${JSON.stringify(name)}, ${id})`).join(', ');

const lone = table([...BINARY, ...GENERAL_CATEGORY], '');
const general = table(GENERAL_CATEGORY, 'gc=');
const script = table(SCRIPT, 'sc=');
const extensions = table(SCRIPT, 'scx=');
const lines = [
  '#[allow(dead_code, clippy::all, clippy::pedantic)]',
  'pub mod __tsr_regex_unicode {',
  `    //! Generated by scripts/regex-unicode.mjs with Node ${process.version} (Unicode ${process.versions.unicode}); do not edit.`,
  '    //! Unicode data for regular expressions compiled at run time. Numbers are encoded as',
  `    //! base-32 digits of \`DIGITS\`, least significant first; the alphabet's second half marks a`,
  '    //! digit that more digits follow.',
  '',
  `    pub const DIGITS: &str = ${JSON.stringify(DIGITS)};`,
  '    /// Case-insensitive equivalence classes without the `u` flag: each class\'s size, first',
  '    /// member and the gaps (minus one) between its sorted members.',
  `    pub const CASE_CLASSES: &str = ${JSON.stringify(encodeClasses(caseClasses(false)))};`,
  '    /// The same with the `u` flag.',
  `    pub const CASE_CLASSES_U: &str = ${JSON.stringify(encodeClasses(caseClasses(true)))};`,
  '    /// For each class with the `u` flag, the index of its simple case folding (what the `v`',
  '    /// flag keeps of a character in `\\q{..}` under `i`).',
  `    pub const CASE_FOLDS_U: &str = ${JSON.stringify(encode(caseFolds(caseClasses(true))))};`,
  '    /// `\\p{Name}`: binary properties and General_Category values, to an index of `SETS`.',
  `    pub static LONE: &[(&str, usize)] = &[${names(lone)}];`,
  '    /// `\\p{General_Category=Value}` (also `gc=`).',
  `    pub static GENERAL_CATEGORY: &[(&str, usize)] = &[${names(general)}];`,
  '    /// `\\p{Script=Value}` (also `sc=`).',
  `    pub static SCRIPT: &[(&str, usize)] = &[${names(script)}];`,
  '    /// `\\p{Script_Extensions=Value}` (also `scx=`).',
  `    pub static SCRIPT_EXTENSIONS: &[(&str, usize)] = &[${names(extensions)}];`,
  '    /// The code points of each property value as sorted, disjoint ranges: the first low',
  '    /// bound, then each range\'s length minus one and the gap (minus two) to the next range.',
  '    pub static SETS: &[&str] = &[',
  ...sets.map(list => `        ${JSON.stringify(encodeSet(list))},`),
  '    ];',
  '}',
  '',
];
writeFileSync(new URL('../native/src/regex_unicode.rs', import.meta.url), lines.join('\n'));
