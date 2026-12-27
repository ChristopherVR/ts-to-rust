// Legacy multi-byte decoding (native/src/host/encoding.rs): GBK and gb18030 on encoding_rs (the
// `host_legacy_text` fragment), Shift_JIS, EUC-JP, Big5 and EUC-KR with tables derived from Node.js
// (the `host_table_text` fragment): one-shot, fatal and streamed decodes compared with Node.js,
// randomized inputs built from the bytes that matter, and the encodings and forms that still fail
// closed.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TABLE_ENCODINGS, decodeModel, decodingTable } from '../src/legacy-text.mjs';
import { matchesNode } from './support/host.mjs';
import { rejects } from './support/compare.mjs';

test('GBK and gb18030 decode as Node.js decodes them', async t => {
  await matchesNode(t, `
const units = (text: string): string => {
  const out: string[] = [];
  for (let i = 0; i < text.length; i++) out.push(text.charCodeAt(i).toString(16));
  return out.join(',');
};

function attempt(label: string, bytes: number[], fatal: boolean): string {
  const decoder = new TextDecoder(label === 'gbk' ? 'gbk' : 'gb18030', { fatal });
  try {
    return units(decoder.decode(new Uint8Array(bytes)));
  } catch (error) {
    return error instanceof TypeError ? 'TypeError: ' + error.message : 'other';
  }
}

export function fixed(): string {
  const cases: number[][] = [
    [0xc4, 0xe3, 0xba, 0xc3], [0x80], [0xff], [0x81], [0x81, 0x30], [0x81, 0x30, 0x81],
    [0x81, 0x30, 0x81, 0x30], [0x84, 0x31, 0xa4, 0x39], [0xe3, 0x32, 0x9a, 0x35], [0x84, 0x31, 0x95, 0x33, 0x41],
    [0xa1, 0x20], [0x81, 0x30, 0x20], [0x81, 0x30, 0x81, 0x20], [0xfe, 0x39, 0xfe, 0x39], [0x41, 0x7f, 0xa8, 0xbf],
  ];
  const lines: string[] = [];
  for (const label of ['gbk', 'gb18030']) {
    for (const bytes of cases) lines.push(attempt(label, bytes, false) + ' / ' + attempt(label, bytes, true));
  }
  return lines.join('; ');
}

export function properties(): string {
  const gbk = new TextDecoder('GB2312');
  const gb = new TextDecoder(' gb18030 ', { fatal: true, ignoreBOM: true });
  return gbk.encoding + ' ' + gbk.fatal + ' ' + gbk.ignoreBOM + ' ' + gb.encoding + ' ' + gb.fatal + ' ' + gb.ignoreBOM;
}

const PICKS = [0x80, 0xff, 0xfe, 0x84, 0xe3, 0x32, 0x9a, 0x36, 0x7f, 0xa1, 0xa2, 0xa8, 0xd7, 0xfa, 0x20, 0x41];

class Random {
  seed = 12345;
  next(): number {
    this.seed = (Math.imul(this.seed, 1103515245) + 12345) >>> 0;
    return this.seed / 4294967296;
  }
  pick(): number {
    const k = this.next();
    if (k < 0.3) return 0x81 + Math.floor(this.next() * 126);
    if (k < 0.55) return 0x30 + Math.floor(this.next() * 10);
    if (k < 0.75) return 0x40 + Math.floor(this.next() * 0xbf);
    if (k < 0.85) return PICKS[Math.floor(this.next() * PICKS.length)] ?? 0;
    return Math.floor(this.next() * 256);
  }
}

export function randomized(): string {
  const random = new Random();
  let hash = 2166136261;
  let errors = 0;
  for (let n = 0; n < 4000; n++) {
    const length = Math.floor(random.next() * 10);
    const bytes: number[] = [];
    for (let i = 0; i < length; i++) bytes.push(random.pick());
    const label = n % 2 === 0 ? 'gbk' : 'gb18030';
    const text = attempt(label, bytes, false) + '|' + attempt(label, bytes, true);
    if (text.includes('TypeError')) errors++;
    for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619) >>> 0;
  }
  return hash + ' ' + errors;
}

export function streamed(): string {
  const decoder = new TextDecoder('gbk');
  const parts = [[0xc4], [0xe3, 0xba], [0xc3, 0x81, 0x30], [0x81, 0x30], [0x41]];
  const out: string[] = [];
  for (const part of parts) out.push(units(decoder.decode(new Uint8Array(part), { stream: true })));
  out.push(units(decoder.decode()));
  // A flush with an unfinished sequence is one replacement character, and the next chunk starts afresh.
  out.push(units(decoder.decode(new Uint8Array([0x81, 0x30]), { stream: true })));
  out.push(units(decoder.decode()));
  out.push(units(decoder.decode(new Uint8Array([0xb0, 0xa1]))));
  return out.join(' / ');
}

export function fatalStream(): string {
  const decoder = new TextDecoder('gb18030', { fatal: true });
  const out: string[] = [];
  const parts = [[0x41, 0xff], [0x81, 0x40], [0x81], [0x20], [0x42]];
  const streams = [true, false, true, true, false];
  for (let i = 0; i < parts.length; i++) {
    try {
      out.push(units(decoder.decode(new Uint8Array(parts[i] ?? []), { stream: streams[i] ?? false })));
    } catch (error) {
      out.push(error instanceof TypeError ? error.message : 'other');
    }
  }
  return out.join(' / ');
}
`);
});

// Shift_JIS, EUC-JP, Big5 and EUC-KR decode with tables the compiler derives from its own Node.js
// (src/legacy-text.mjs), whose decoders are ICU's, not WHATWG's.
test('the derived tables decode every two-byte input as Node.js does', () => {
  for (const encoding of TABLE_ENCODINGS) {
    if (encoding === 'iso-2022-jp') continue;
    const table = decodingTable(encoding);
    const decoder = new TextDecoder(encoding);
    for (let a = 0; a < 256; a++) {
      for (let b = 0; b < 256; b++) {
        for (const bytes of [[a, b], [a, b, 0x41], [a, b, 0xa1], [a, b, 0xa1, 0xa1], [0x8f, a, b]]) {
          assert.equal(decodeModel(table, bytes), decoder.decode(new Uint8Array(bytes)), `${encoding} ${bytes}`);
        }
      }
    }
  }
});

test('Shift_JIS, EUC-JP, Big5 and EUC-KR decode as Node.js decodes them', async t => {
  await matchesNode(t, `
const units = (text: string): string => {
  const out: string[] = [];
  for (let i = 0; i < text.length; i++) out.push(text.charCodeAt(i).toString(16));
  return out.join(',');
};

function decoders(fatal: boolean): TextDecoder[] {
  return [new TextDecoder('shift_jis', { fatal }), new TextDecoder('euc-jp', { fatal }), new TextDecoder('big5', { fatal }),
    new TextDecoder('euc-kr', { fatal })];
}

function attempt(decoder: TextDecoder, bytes: number[], stream: boolean): string {
  try {
    return units(decoder.decode(new Uint8Array(bytes), { stream }));
  } catch (error) {
    return error instanceof TypeError ? 'TypeError: ' + error.message : 'other';
  }
}

class Random {
  seed = 4242;
  next(): number {
    this.seed = (Math.imul(this.seed, 1103515245) + 12345) >>> 0;
    return this.seed / 4294967296;
  }
  pick(): number {
    const k = this.next();
    if (k < 0.45) return 0x81 + Math.floor(this.next() * 126);
    if (k < 0.6) return 0x40 + Math.floor(this.next() * 0x40);
    if (k < 0.7) return [0x8e, 0x8f, 0x80, 0xa0, 0xff, 0x20][Math.floor(this.next() * 6)] ?? 0;
    return Math.floor(this.next() * 256);
  }
}

export function fixed(): string {
  const cases: number[][] = [[0x82, 0xa0], [0x80], [0xa0], [0x88, 0x62], [0xc8, 0x7e], [0x81, 0x41], [0xb0, 0xa1], [0x8e, 0xa1],
    [0x8f, 0xb0, 0xa1], [0x8f, 0xb0], [0x8f], [0x81, 0x20], [0xc9, 0xa1], [0x5c, 0x7e], [0xa4, 0x40], [0x87, 0x40]];
  const lines: string[] = [];
  for (const fatal of [false, true]) {
    for (const decoder of decoders(fatal)) for (const bytes of cases) lines.push(decoder.encoding + ' ' + attempt(decoder, bytes, false));
  }
  return lines.join('; ');
}

export function randomized(): string {
  const random = new Random();
  let hash = 2166136261;
  for (const fatal of [false, true]) {
    for (const decoder of decoders(fatal)) {
      for (let n = 0; n < 3000; n++) {
        const length = Math.floor(random.next() * 12);
        const bytes: number[] = [];
        for (let i = 0; i < length; i++) bytes.push(random.pick());
        // Some inputs arrive in streamed pieces (but EUC-JP's, whose three-byte sequences ICU
        // mishandles when split, see the next test).
        let text = '';
        if (n % 3 === 0 && decoder.encoding !== 'euc-jp') {
          let i = 0;
          while (i < bytes.length) {
            const size = 1 + Math.floor(random.next() * 3);
            text += attempt(decoder, bytes.slice(i, i + size), true) + '/';
            i += size;
          }
          text += attempt(decoder, [], false);
        } else {
          text = attempt(decoder, bytes, false);
        }
        for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619) >>> 0;
      }
    }
  }
  return String(hash);
}

export function streamedJapanese(): string {
  const decoder = new TextDecoder('euc-jp');
  const parts = [[0xa4], [0xa2, 0x8f], [0xb0, 0xa1], [0x8e], [0xa1, 0x41], [0xb0]];
  const out = parts.map(part => units(decoder.decode(new Uint8Array(part), { stream: true })));
  out.push(units(decoder.decode()));
  return out.join(' / ');
}

export function properties(): string {
  const decoder = new TextDecoder('Shift-JIS', { fatal: true });
  return decoder.encoding + ' ' + decoder.fatal + ' ' + new TextDecoder('x-euc-jp').encoding + ' ' + new TextDecoder('cseuckr').encoding;
}
`);
});

// ISO-2022-JP runs ICU's state machine (native/src/host/encoding.rs, `iso2022jp_chunk`) with
// the JIS X 0208 table derived from Node.js: escape sequences, the empty segment error, bytes an
// invalid escape returns to read again (across chunks too), and Node.js's output buffer, which
// fills (a TypeError even without `fatal`) when replayed bytes add output.
test('ISO-2022-JP decodes as Node.js decodes it', async t => {
  await matchesNode(t, `
const units = (text: string): string => {
  const out: string[] = [];
  for (let i = 0; i < text.length; i++) out.push(text.charCodeAt(i).toString(16));
  return out.join(',');
};

function attempt(decoder: TextDecoder, bytes: number[], stream: boolean): string {
  try {
    return units(decoder.decode(new Uint8Array(bytes), { stream }));
  } catch (error) {
    return error instanceof TypeError ? 'TypeError: ' + error.message : 'other';
  }
}

function hashOf(hash: number, text: string): number {
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619) >>> 0;
  return hash;
}

export function fixed(): string {
  const cases: number[][] = [
    [0x1b, 0x24, 0x42, 0x30, 0x21, 0x1b, 0x28, 0x42, 0x41], [0x1b, 0x24, 0x40, 0x24, 0x22], [0x1b, 0x28, 0x4a, 0x5c, 0x7e],
    [0x1b, 0x28, 0x49, 0x31, 0x5f, 0x60], [0x1b, 0x24, 0x42, 0x1b, 0x28, 0x42, 0x41], [0x1b, 0x28, 0x48, 0x41], [0x1b, 0x26, 0x40],
    [0x1b, 0x4e, 0x41], [0x1b, 0x4f, 0x41], [0x1b, 0x41], [0x1b], [0x1b, 0x24], [0x1b, 0x24, 0x28], [0x1b, 0x24, 0x28, 0x44, 0x30, 0x21],
    [0x1b, 0x24, 0x42, 0x30], [0x1b, 0x24, 0x42, 0x30, 0x0a, 0x41], [0x1b, 0x24, 0x42, 0x80, 0x21], [0x1b, 0x24, 0x42, 0x21, 0x80],
    [0x1b, 0x24, 0x42, 0x29, 0x21], [0x1b, 0x24, 0x42, 0x30, 0x1b, 0x28, 0x42], [0x0e, 0x41, 0x0f], [0x80, 0xa1, 0xff],
    [0x1b, 0x28, 0x49, 0x0d, 0x41], [0x1b, 0x2e, 0x41, 0x1b, 0x4e, 0x41], [0x1b, 0x24, 0x41, 0x30, 0x21],
  ];
  const lines: string[] = [];
  for (const fatal of [false, true]) {
    const decoder = new TextDecoder('iso-2022-jp', { fatal });
    for (const bytes of cases) lines.push(attempt(decoder, bytes, false));
  }
  return lines.join('; ');
}

export function streamed(): string {
  const lines: string[] = [];
  const runs: number[][][] = [
    [[0x1b, 0x24], [0x42, 0x30], [0x21, 0x1b], [0x28, 0x42, 0x41], []],
    [[0x1b, 0x24, 0x28], [0x5a], []],
    [[0x1b, 0x24], [0x5a], [0x41]],
    [[0x1b, 0x24, 0x28], [0x5a, 0x42], [0x41]],
    [[0x1b, 0x24, 0x42, 0x30], [], [0x21], [0x30]],
  ];
  for (const fatal of [false, true]) {
    for (const parts of runs) {
      const decoder = new TextDecoder('iso-2022-jp', { fatal });
      lines.push(parts.map((part, i) => attempt(decoder, part, i < parts.length - 1)).join(' / '));
    }
  }
  return lines.join('; ');
}

export function properties(): string {
  const decoder = new TextDecoder('csISO2022JP', { fatal: true });
  return decoder.encoding + ' ' + decoder.fatal + ' ' + decoder.ignoreBOM;
}

export function everyTwoBytes(): string {
  let hash = 2166136261;
  for (const fatal of [false, true]) {
    const decoder = new TextDecoder('iso-2022-jp', { fatal });
    for (let a = 0; a < 256; a++) {
      hash = hashOf(hash, attempt(decoder, [a], false));
      for (let b = 0; b < 256; b++) {
        hash = hashOf(hash, attempt(decoder, [a, b], false));
        hash = hashOf(hash, attempt(decoder, [0x1b, 0x24, 0x42, a, b], false));
        hash = hashOf(hash, attempt(decoder, [0x1b, a, b], false));
      }
    }
  }
  return String(hash);
}

const ALPHABET = [0x1b, 0x1b, 0x24, 0x28, 0x42, 0x40, 0x4a, 0x49, 0x48, 0x44, 0x41, 0x43, 0x4e, 0x4f, 0x2e, 0x26, 0x0a, 0x0d,
  0x0e, 0x0f, 0x21, 0x30, 0x7e, 0x7f, 0x80, 0xa1, 0x5c, 0x20, 0x00, 0x46];

class Random {
  seed = 2022;
  next(): number {
    this.seed = (Math.imul(this.seed, 1103515245) + 12345) >>> 0;
    return this.seed / 4294967296;
  }
  pick(): number {
    const k = this.next();
    if (k < 0.7) return ALPHABET[Math.floor(this.next() * ALPHABET.length)] ?? 0;
    if (k < 0.9) return 0x21 + Math.floor(this.next() * 94);
    return Math.floor(this.next() * 256);
  }
}

export function randomized(): string {
  const random = new Random();
  let hash = 2166136261;
  let errors = 0;
  for (let n = 0; n < 30000; n++) {
    const decoder = new TextDecoder('iso-2022-jp', { fatal: random.next() < 0.3 });
    const count = 1 + Math.floor(random.next() * 4);
    let text = '';
    for (let c = 0; c < count; c++) {
      const length = Math.floor(random.next() * (random.next() < 0.5 ? 4 : 12));
      const bytes: number[] = [];
      for (let i = 0; i < length; i++) bytes.push(random.pick());
      const stream = c < count - 1 ? random.next() < 0.85 : random.next() < 0.1;
      const part = attempt(decoder, bytes, stream);
      if (part.startsWith('TypeError')) errors++;
      text += part + '/';
    }
    hash = hashOf(hash, text);
  }
  return hash + ' ' + errors;
}
`);
});

test('decoders chosen at run time from finite label unions match Node.js', async t => {
  await matchesNode(t, `
function decodePair(bytes: Uint8Array, label: 'big5' | 'utf-8'): string {
  const decoder = new TextDecoder(label);
  return decoder.encoding + ':' + decoder.decode(bytes);
}
function decodeJis(bytes: Uint8Array, label: 'iso-2022-jp' | 'shift_jis' | 'utf-8'): string {
  const decoder = new TextDecoder(label);
  return decoder.encoding + ':' + decoder.decode(bytes);
}
function decodeMixed(bytes: Uint8Array, label: 'big5' | 'gbk' | 'euc-kr' | 'utf-8'): string {
  const decoder = new TextDecoder(label);
  return decoder.encoding + ':' + decoder.decode(bytes);
}
export function run(): string {
  const big5 = Uint8Array.of(0xa4, 0xa4, 0xa4, 0xe5);
  const utf8 = Uint8Array.of(0x68, 0x69);
  const jis = Uint8Array.of(0x1b, 0x24, 0x42, 0x24, 0x22, 0x1b, 0x28, 0x42);
  const sjis = Uint8Array.of(0x82, 0xa0);
  const gbk = Uint8Array.of(0xc4, 0xe3, 0xba, 0xc3);
  const euckr = Uint8Array.of(0xb0, 0xa1);
  return [
    decodePair(big5, 'big5'),
    decodePair(utf8, 'utf-8'),
    decodeJis(jis, 'iso-2022-jp'),
    decodeJis(sjis, 'shift_jis'),
    decodeJis(utf8, 'utf-8'),
    decodeMixed(big5, 'big5'),
    decodeMixed(gbk, 'gbk'),
    decodeMixed(euckr, 'euc-kr'),
    decodeMixed(utf8, 'utf-8'),
  ].join(' | ');
}
`);
});
