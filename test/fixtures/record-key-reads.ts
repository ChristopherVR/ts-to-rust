const INDEX = { chpx: 12, papx: 13, clx: 33 } as const;
type Key = keyof typeof INDEX;
interface Names { readonly first: string; readonly last: string; readonly nick?: string }

function offset(base: number, key: Key): number {
  return base + INDEX[key] * 8;
}

function part(names: Names, which: 'first' | 'last'): string {
  return names[which];
}

function maybe(names: Names, which: 'first' | 'nick'): string {
  return names[which] ?? '-';
}

export function keyed(): string {
  const names: Names = { first: 'Ada', last: 'Lovelace' };
  const keys: Key[] = ['chpx', 'papx', 'clx'];
  return keys.map(key => offset(100, key)).join(',') + ' ' + part(names, 'first') + part(names, 'last')
    + ' ' + maybe(names, 'nick') + maybe({ ...names, nick: 'A' }, 'nick') + maybe(names, 'first');
}
