interface Config { server: { host: string; port: number }; tags: string[]; name: string; next?: Config }
function make(n: number): Config {
  const out: Record<string, unknown> = { name: 'x' + n };
  out['server'] = { host: 'h', port: n };
  out['tags'] = ['a', 'b'];
  return out as unknown as Config;
}
function port(s: Config['server']): number { return s.port; }
const base: Config = { server: { host: 'b', port: 9 }, tags: [], name: 'base' };
function names(l: Config[]): string { return l.map(c => c.name).join(); }
export function a(): string {
  const c = make(1); const d: Config = { ...c, name: 'd', next: c };
  c.server.port = 7;
  c.tags.push('z');
  return [port(d.server), d.next?.name, d.next === c, d.tags.length, names([c, d, base]), JSON.stringify(d), base.server.host].join('|');
}
export function b(): string {
  const m = new Map<string, Config>(); m.set('q', make(3)); m.set('r', base);
  let s = ''; for (const [k, v] of m) s += k + v.server.port + (v.next === undefined);
  const g = m.get('q'); if (g) { g.name = 'changed'; } return s + m.get('q')!.name + m.get('nope')?.name;
}
export function d(): string { const { server: { host }, tags, name } = make(4); return host + tags.join() + name; }
