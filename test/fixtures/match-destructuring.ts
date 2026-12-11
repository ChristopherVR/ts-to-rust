function decodePercents(segment: string): string {
  let out = '';
  for (const [whole, hex] of segment.matchAll(/%([0-9A-Fa-f]{2})|(x)/g)) {
    out += hex === undefined ? '[' + whole + ']' : String.fromCharCode(parseInt(hex, 16));
  }
  return out;
}

function parts(text: string): string {
  const match = /^(\w+)(?:-(\d+))?(-)?$/.exec(text);
  if (!match) return 'none';
  const [all, name, number, , missing] = match;
  return [all, name, number ?? 'u', missing ?? 'u'].join('|');
}

export function matches(): string {
  return decodePercents('a%41%2fbx%7E') + ' ' + parts('abc-12') + ' ' + parts('abc') + ' ' + parts('abc-1-') + ' ' + parts('-');
}
