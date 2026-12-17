// TypeScript programs that compare Intl.Collator and Intl.Segmenter with Node.js on random text:
// test/intl-icu.test.mjs runs small ones, scripts/icu-check.mjs large ones. Each program makes
// its text with its own seeded generator, so Node.js and the compiled program see the same
// strings, and prints every result.

// Pieces of random text: letters with and without accents in several scripts and cases,
// combining marks, Hangul syllables and jamo, Han (in and outside the BMP), kana, Thai, emoji
// sequences, ASCII digits, punctuation and spaces.
const TEXT_PIECES = [
  'a', 'A', 'b', 'B', 'c', 'C', 'e', 'E', 'é', 'É', 'è', 'ê', 'ë', 'o', 'O', 'ö', 'Ö', 'ø', 'Ø', 'å', 'Å', 'ä', 'Ä',
  'u', 'ü', 'Ü', 'n', 'ñ', 'Ñ', 's', 'ß', 'ẞ', 'z', 'Z', 'ž', 'Ž', 'č', 'Č', 'ch', 'Ch', 'CH', 'll', 'ij', 'IJ', 'æ', 'Æ',
  'œ', 'þ', 'ð', 'ı', 'İ', 'i', 'I', 'ł', 'Ł', 'ș', 'ş', 'ţ', 'ā', 'ǎ', 'ă', 'ą', 'ő', 'ű', 'y', 'Y', 'w', 'v', 'V',
  'e\u0301', 'a\u030A', 'o\u0308', 'u\u0308\u0301', 'n\u0303', 'c\u0327', '\u0301', '\u0323\u0302',
  'α', 'Α', 'ά', 'β', 'ς', 'σ', 'Σ', 'ω', 'ώ', 'ϊ', 'а', 'А', 'ё', 'Ё', 'е', 'и', 'й', 'ж', 'я', 'ї', 'ґ',
  'א', 'ב', 'ש', 'ا', 'ب', 'ي', 'ى', 'ة', 'क', 'ख', 'क्ष', 'ि', 'ा', 'ক', 'த', 'ก', 'ข', 'เ', 'ไ', 'ำ',
  '가', '각', '나', '한', '글', 'ㄱ', 'ㅏ', 'ᄀ', 'ᅡ', 'ᆨ', '中', '国', '汉', '字', '一', '二', '日', '本', '𠀀', '𪚥',
  'あ', 'ア', 'ｱ', 'か', 'が', 'ー', 'ん', '0', '1', '2', '9', '10', '00', '42', ' ', '  ', '-', '_', '.', ',', "'",
  '"', '!', '?', '&', '@', '#', '/', '(', ')', '\u00A0', '\t', 'ﬁ', '①', '½', '²', 'Ⅳ', '$', '€', '¥',
  '😀', '👍🏽', '👨‍👩‍👧', '🇿🇦', '❤️', '#️⃣', '\u200D', '\u200B',
];

// Pieces of random text for segmentation: those above, sentence punctuation and breaks in
// several scripts, abbreviations, numbers with points, quotes and brackets after a full stop,
// emoji modifier and tag sequences, Indic conjuncts, Hangul jamo runs, prepended marks, control
// characters and unpaired surrogates.
const SEGMENT_PIECES = [
  ...TEXT_PIECES, '. ', '.', '? ', '! ', '?! ', '...', '. A', '. a', '.\n', '\n', '\r\n', '\r', '\n\n', '。', '！', '？',
  '」。', '．', ';', ' ; ', '·', '\u2029', '\u2028', '\u0085', 'Mr. ', 'e.g. ', 'U.S. ', '3.14', '1. ', '."', '.) ',
  '.” ', '’', '«', '»', '¿', '¡', ' (', ') ', '[', '] ', '؟ ', '۔ ', '। ', '॥ ', '፧ ', '։ ', '։', '. ', 'Γεια; ', ';',
  '\u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}', '👩🏽‍💻', '🏳️‍🌈', '\u{1F1FA}', 'क्‍ष', 'स्त्र',
  'ᄀ가ᅡᆨᆨ', '\u0600', '\u0605', '\u06DD', '\u0BCD', '\u0D4E', 'ᄒ', '\u0E33', '\u0300\u0300', '\u001B', '\u0000',
  '\uD800', '\uDFFF', '\uDBFF', 'x\u20E3',
];

// Pieces of random text for word segmentation: those for segmentation and words of each
// dictionary ICU segments with (Thai, Lao, Burmese, Khmer, Chinese and Japanese), runs of kana,
// Hangul, Kangxi radicals, compatibility ideographs, halfwidth katakana and numbers between
// letters. Without the prolonged sound marks (ー, ｰ) and halfwidth sound marks (ﾞ, ﾟ): a run of
// Chinese or Japanese text that starts with one segments differently depending on what Node.js
// segmented before, and the runtime stops (docs/language/strings.md).
const WORD_PIECES = [
  ...SEGMENT_PIECES.filter(piece => !/[\u30FC\uFF70\uFF9E\uFF9F]/u.test(piece)),
  'กงพัด', 'นาแห้ว', 'วิราคะ', 'แชมเปญ', 'ดาว', 'ยักย้าย', 'เจมส์', 'คลีนิค', 'ฝนเทียม', 'หลังคา', 'กถา', 'นิตยทาน',
  'วิศวกรรม', 'แด', 'ดำรี', 'ยาคุ', 'ภาษาไทย', 'ๆ', 'ฯ', 'ก', 'ั', '่', 'ເນໂກ', 'ລາໄປ', 'ການຈົ່ມ', 'ສິລະປະຫັດຖະກຳ', 'ວິກົນ',
  'ကစားသမား', 'ဖန်ပေါင်းချောင်', 'သွားကြိတ်', 'ပြိုင်တု', 'အမ', 'နှံကောင်', 'ជិតការហើយ', 'ថ្លែងសុន្ទរកថ', 'ពិនិតា',
  'វាយប្រតប់គ្នា', 'あぁ', '奈江豊平川', '癡', 'かいつける', '子成場', '直须', 'ささげ', '客机', '石灰岩', 'だぶだぶ',
  'はたして', '尼羅河', '突っ張る', 'めざす', '嵯峨天竜寺', 'オベボソ川', '干からびる', 'セキセイインコ', '繰返し文',
  '東京都', 'カタカナ', 'ﾃｽﾄ', '々', '〆', '⼈', '⽇', '⺀', '豈', '㌀', '㋐', '゛', '゜', '\u3099', '한국어', '서울',
  '3.5', '1,000', 'a1', 'x_y', "can't", 'e.g.', 'ש"ס', "ג'", 'a:b',
];

// The program's generator: mulberry32 over `seed`, with `pick` choosing a piece.
function generator(seed, pieces) {
  return `let state = ${seed | 0};
function random(): number {
  state = (state + 0x6D2B79F5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const PIECES: string[] = ${JSON.stringify(pieces)};
function pick(list: string[]): string {
  return list[Math.floor(random() * list.length)] ?? '';
}
function text(count: number): string {
  let value = '';
  const length = Math.floor(random() * count);
  for (let i = 0; i < length; i++) value += pick(PIECES);
  return value;
}
`;
}

const RESULT = `function sign(value: number): string {
  return value < 0 ? '<' : value > 0 ? '>' : '=';
}
`;

// Collators of each locale in `locales` with each option set in `options` (object literals as
// TypeScript source), comparing `pairs` random pairs: about half are a string and a small change
// of it (a piece added, removed or replaced, the case changed), so that pairs often differ only
// at the secondary or tertiary level. One line per collator: the results as `<`, `=` and `>`,
// and the first words of the list sorted with `compare`. The pieces have no digits other than
// ASCII and no unpaired surrogates, which the runtime does not compare (docs/language/strings.md).
export function collationProgram({ seed, pairs, locales, options, sorted = 12 }) {
  return `${generator(seed, TEXT_PIECES)}${RESULT}
function pieces(count: number): string[] {
  const list: string[] = [];
  const length = Math.floor(random() * count);
  for (let i = 0; i < length; i++) list.push(pick(PIECES));
  return list;
}
function change(list: string[]): string {
  const choice = random();
  const at = Math.floor(random() * (list.length + 1));
  if (choice < 0.2) return list.join('').toUpperCase();
  if (choice < 0.3) return list.join('').toLowerCase();
  const changed = list.slice();
  if (choice < 0.55) changed.splice(at, 0, pick(PIECES));
  else if (choice < 0.8) changed.splice(at, 1, pick(PIECES));
  else changed.splice(at, 1);
  return changed.join('');
}
function report(compare: (a: string, b: string) => number, firsts: string[], seconds: string[]): string {
  let line = '';
  for (let i = 0; i < firsts.length; i++) line += sign(compare(firsts[i] ?? '', seconds[i] ?? ''));
  return line;
}
${locales.map((locale, index) => `function collate${index}(firsts: string[], seconds: string[], lines: string[]): void {
${options.map(option => `  {
    const collator = new Intl.Collator(${JSON.stringify(locale)}, ${option});
    const words = firsts.slice(0, ${sorted * 2});
    words.sort(collator.compare);
    lines.push(${JSON.stringify(`${locale} ${option} `)} + report((a, b) => collator.compare(a, b), firsts, seconds)
      + ' ' + JSON.stringify(words.slice(0, ${sorted})));
  }`).join('\n')}
}
`).join('')}export function collation(): string {
  const firsts: string[] = [];
  const seconds: string[] = [];
  for (let i = 0; i < ${pairs}; i++) {
    const first = pieces(7);
    firsts.push(first.join(''));
    seconds.push(random() < 0.5 ? change(first) : text(7));
  }
  const lines: string[] = [];
${locales.map((_, index) => `  collate${index}(firsts, seconds, lines);`).join('\n')}
  return lines.join('\\n');
}
export function localeCompare(): string {
  let line = '';
  for (let i = 0; i < ${Math.min(pairs, 2000)}; i++) {
    const a = text(5);
    const b = random() < 0.5 ? a.toUpperCase() : text(5);
${locales.slice(0, 4).map(locale => `    line += sign(a.localeCompare(b, ${JSON.stringify(locale)}, { sensitivity: 'accent' }));`).join('\n')}
  }
  return line;
}
`;
}

// Segmenters of each locale in `locales` with granularity grapheme and sentence, over `texts`
// random texts: one line per text and segmenter, with each segment's index and length, and
// `containing` of a few random indices (some past the end, negative or fractional).
export function segmentationProgram({ seed, texts, locales }) {
  return `${generator(seed, SEGMENT_PIECES)}
function describe(segments: Intl.Segments, length: number): string {
  let line = '';
  for (const { segment, index } of segments) line += index + ':' + segment.length + ' ';
  for (let i = 0; i < 3; i++) {
    const at = Math.floor(random() * (length + 4)) - 2 + (random() < 0.2 ? 0.5 : 0);
    const found = segments.containing(at);
    line += '@' + at + '=' + (found ? found.index + '+' + found.segment.length : 'none') + ' ';
  }
  return line;
}
export function segmentation(): string {
  const lines: string[] = [];
  const locales = ${JSON.stringify(locales)} as const;
  for (let i = 0; i < ${texts}; i++) {
    const value = text(i % 5 === 0 ? 60 : 12);
    for (const locale of locales) {
      lines.push(describe(new Intl.Segmenter(locale, { granularity: 'grapheme' }).segment(value), value.length));
      lines.push(describe(new Intl.Segmenter(locale, { granularity: 'sentence' }).segment(value), value.length));
    }
  }
  return lines.join('\\n');
}
export function shapes(): string {
  const segmenter = new Intl.Segmenter('en', { granularity: 'sentence' });
  const value = text(30) + '. ' + text(30);
  const spread = [...segmenter.segment(value)];
  const listed = Array.from(segmenter.segment(value), part => part.segment);
  const first = spread[0];
  return JSON.stringify(spread) + ' ' + listed.length + ' ' + (first ? first.input === value : 'empty');
}
`;
}

// Word segmenters of each locale in `locales` over `texts` random texts: one line per text and
// segmenter, with each segment's index, length and isWordLike.
export function wordSegmentationProgram({ seed, texts, locales }) {
  return `${generator(seed, WORD_PIECES)}
function describe(segments: Intl.Segments): string {
  let line = '';
  for (const { segment, index, isWordLike } of segments) line += index + ':' + segment.length + (isWordLike ? '*' : '') + ' ';
  return line;
}
export function words(): string {
  const lines: string[] = [];
  const segmenters = [${locales.map(locale => `new Intl.Segmenter(${JSON.stringify(locale)}, { granularity: 'word' })`).join(', ')}];
  for (let i = 0; i < ${texts}; i++) {
    const value = text(i % 5 === 0 ? 80 : 14);
    for (const segmenter of segmenters) lines.push(describe(segmenter.segment(value)));
  }
  return lines.join('\\n');
}
`;
}
