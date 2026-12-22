// The locales the compiler's Node.js (ICU) has, for locales chosen when a program runs
// (docs/language/numbers.md#locales-known-only-at-run-time).
//
// Node.js embeds the ICU data package in its executable; its table of contents names a bundle per
// installed locale. A constructor's available locales (ECMA-402's [[AvailableLocales]]) are those
// it resolves to themselves, also without their script (V8 adds `zh-TW` for `zh-Hant-TW`).

import { readFileSync } from 'node:fs';

let installed;
// The names of the ICU data items, or undefined when the executable holds no ICU data (a Node.js
// built against the system's ICU).
function icuItems() {
  let executable;
  try {
    executable = readFileSync(process.execPath);
  } catch {
    return;
  }
  const named = executable.indexOf(Buffer.from('/brkitr/word.brk\0'));
  if (named < 0) return;
  // The common data package: its header (magic bytes `DA 27`), then its table of contents.
  const magic = Buffer.from([0xDA, 0x27]);
  for (let at = executable.lastIndexOf(magic, named); at >= 2; at = executable.lastIndexOf(magic, at - 1)) {
    const start = at - 2;
    if (executable.toString('latin1', start + 12, start + 16) !== 'CmnD') continue;
    const toc = start + executable.readUInt16LE(start);
    const count = executable.readUInt32LE(toc);
    if (count > 100000) continue;
    const names = [];
    for (let index = 0; index < count; index++) {
      const name = toc + executable.readUInt32LE(toc + 4 + 8 * index);
      names.push(executable.toString('latin1', name, executable.indexOf(0, name)));
    }
    if (names.some(name => name.endsWith('/brkitr/word.brk'))) return names;
  }
}

// Every installed locale tag, and each without its script.
function candidates() {
  if (installed) return installed;
  const tags = new Set(['en-US-u-va-posix']);
  const add = tag => {
    tags.add(tag);
    const parts = tag.split('-');
    if (parts[1]?.length === 4) tags.add([parts[0], ...parts.slice(2)].join('-'));
  };
  const items = icuItems();
  if (items) {
    for (const item of items) {
      const name = /^icudt\d+[lb]\/([a-z]{2,3}(?:_[A-Za-z0-9]+)*)\.res$/u.exec(item)?.[1];
      if (name) add(name.replaceAll('_', '-'));
    }
  } else {
    // Without the table of contents, every language with every region and script Node.js knows.
    const letters = 'abcdefghijklmnopqrstuvwxyz';
    const languages = [];
    for (const a of letters) for (const b of letters) {
      languages.push(a + b);
      for (const c of letters) languages.push(a + b + c);
    }
    const regions = [];
    for (const a of letters.toUpperCase()) for (const b of letters.toUpperCase()) regions.push(a + b);
    regions.push('001', '150', '419');
    const found = Intl.NumberFormat.supportedLocalesOf(languages.filter(language => {
      try {
        return Intl.getCanonicalLocales(language)[0] === language;
      } catch {
        return false;
      }
    }));
    const scripts = ['Latn', 'Cyrl', 'Arab', 'Hans', 'Hant', 'Deva', 'Beng', 'Guru', 'Java', 'Mtei', 'Olck', 'Adlm', 'Rohg', 'Tfng', 'Vaii', 'Shaw'];
    for (const language of found) {
      add(language);
      for (const script of [undefined, ...scripts]) {
        const base = script ? `${language}-${script}` : language;
        if (script && new Intl.NumberFormat(base).resolvedOptions().locale !== base) continue;
        add(base);
        for (const region of regions) add(`${base}-${region}`);
      }
    }
  }
  installed = [...tags].sort();
  return installed;
}

const available = new Map();
// The available locales of the constructor `Intl[kind]`, sorted.
export function availableLocales(kind) {
  if (!available.has(kind)) {
    const options = kind === 'DisplayNames' ? { type: 'region' } : undefined;
    available.set(kind, candidates().filter(tag => {
      try {
        return new Intl[kind](tag, options).resolvedOptions().locale === tag;
      } catch {
        return false;
      }
    }));
  }
  return available.get(kind);
}
