// Generates native/src/host/icu_word.bin, the data of `Intl.Segmenter` with granularity 'word'
// (docs/language/strings.md): the compiled word break rules and the dictionaries of ICU4C, which
// the runtime (native/src/host/icu.rs) runs as ICU4C does. They are read from the ICU data that
// this Node.js embeds in its executable (icudt78l.dat, byte for byte the data of the ICU 78.2
// release), so the program segments with exactly the data Node.js uses:
//
//   node scripts/icu-word-data.mjs
//
// The file holds a count, each payload's end offset, then the payloads (each without its ICU data
// header; dictionaries cut after their trie), in this order: word.brk, word_POSIX.brk,
// thaidict.dict, laodict.dict, burmesedict.dict, khmerdict.dict, cjdict.dict.
import { readFileSync, writeFileSync } from 'node:fs';

if (process.versions.node !== '24.14.1' || process.versions.icu !== '78.2') throw new Error('Use Node 24.14.1 (ICU 78.2)');

const executable = readFileSync(process.execPath);
// The common data package: its header, then a table of contents naming each item.
const marker = Buffer.from('icudt78l/brkitr/word.brk\0');
const named = executable.indexOf(marker);
if (named < 0) throw new Error('No ICU data in this Node.js');
let items;
for (let start = executable.lastIndexOf(Buffer.from([0xDA, 0x27]), named) - 2; start >= 0;
  start = executable.lastIndexOf(Buffer.from([0xDA, 0x27]), start + 1) - 2) {
  const headerSize = executable.readUInt16LE(start);
  if (executable.toString('latin1', start + 12, start + 16) !== 'CmnD') continue;
  const toc = start + headerSize;
  const count = executable.readUInt32LE(toc);
  const entries = [];
  for (let index = 0; index < count; index++) {
    const name = toc + executable.readUInt32LE(toc + 4 + 8 * index);
    entries.push([executable.toString('latin1', name, executable.indexOf(0, name)), toc + executable.readUInt32LE(toc + 8 + 8 * index)]);
  }
  if (!entries.some(([name]) => name === 'icudt78l/brkitr/word.brk')) continue;
  items = new Map(entries.map(([name, at], index) => [name, executable.subarray(at, entries[index + 1]?.[1])]));
  break;
}
if (!items) throw new Error('No ICU data package in this Node.js');

// An item without its data header (`DataHeader`: its size, then `UDataInfo`).
const body = name => {
  const item = items.get(`icudt78l/brkitr/${name}`);
  if (!item) throw new Error(`No ${name}`);
  if (item.readUInt8(8) !== 0) throw new Error(`${name} is not little-endian`);
  return item.subarray(item.readUInt16LE(0));
};
const rules = name => {
  const data = body(name);
  if (data.readUInt32LE(0) !== 0xB1A0) throw new Error(`${name} is not break rules`);
  return data.subarray(0, data.readUInt32LE(8));
};
// A dictionary's indexes, then its trie (the indexes name where the trie ends).
const dictionary = name => {
  const data = body(name);
  return data.subarray(0, data.readInt32LE(4));
};

const payloads = [rules('word.brk'), rules('word_POSIX.brk'), dictionary('thaidict.dict'), dictionary('laodict.dict'),
  dictionary('burmesedict.dict'), dictionary('khmerdict.dict'), dictionary('cjdict.dict')];
const header = Buffer.alloc(4 + 4 * payloads.length);
header.writeUInt32LE(payloads.length, 0);
let end = 0;
payloads.forEach((payload, index) => header.writeUInt32LE(end += payload.length, 4 + 4 * index));
writeFileSync('native/src/host/icu_word.bin', Buffer.concat([header, ...payloads]));
console.log(`${payloads.length} payloads, ${end} bytes`);
