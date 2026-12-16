// GBK and gb18030 decoding (native/src/host/encoding.rs, the `host_legacy_text` fragment on
// encoding_rs): one-shot, fatal and streamed decodes compared with Node.js, randomized inputs
// built from the bytes that matter (leads, digits, trail bytes), and the encodings and forms that
// still fail closed.
import { test } from 'node:test';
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

test('the other multi-byte legacy encodings still fail at conversion', async t => {
  await rejects(t, [
    ['Shift_JIS', "export function f(b: Uint8Array): string { return new TextDecoder('shift_jis').decode(b); }",
      /shift_jis encoding is not supported by the host layer/u],
    ['Big5', "export function f(b: Uint8Array): string { return new TextDecoder('big5').decode(b); }",
      /big5 encoding is not supported by the host layer/u],
    ['EUC-KR', "export function f(b: Uint8Array): string { return new TextDecoder('euc-kr').decode(b); }",
      /euc-kr encoding is not supported by the host layer/u],
  ]);
});
