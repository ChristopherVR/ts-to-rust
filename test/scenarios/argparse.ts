type OptType = 'string' | 'number' | 'boolean';
interface OptSpec { type: OptType; alias?: string; default?: string | number | boolean; required?: boolean; multiple?: boolean; describe: string }
type ValueOf<O extends OptSpec> = O['type'] extends 'string' ? string : O['type'] extends 'number' ? number : boolean;
type Parsed<T extends Record<string, OptSpec>> = { [K in keyof T]: T[K]['multiple'] extends true ? ValueOf<T[K]>[] : T[K] extends { default: string | number | boolean } | { required: true } ? ValueOf<OptSpec & T[K]> : ValueOf<T[K]> | undefined } & { _: string[] };
function parse<const T extends Record<string, OptSpec>>(argv: string[], spec: T): Parsed<T> {
  const out: Record<string, unknown> & { _: string[] } = { _: [] }; const alias = new Map<string, string>();
  for (const [k, s] of Object.entries(spec)) { if (s.alias) alias.set(s.alias, k); if (s.default !== undefined) out[k] = s.default; if (s.multiple) out[k] = []; }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!; if (a === '--') { out._.push(...argv.slice(i + 1)); break; } if (!a.startsWith('-')) { out._.push(a); continue; }
    let [name, value] = a.replace(/^--?/, '').split('=', 2) as [string, string | undefined]; let neg = false; if (name.startsWith('no-')) { neg = true; name = name.slice(3); }
    const key = alias.get(name) ?? name; const s = spec[key]; if (!s) throw new Error(`Unknown option: ${a}`);
    let v: string | number | boolean; if (s.type === 'boolean') v = !neg; else { value ??= argv[++i]; if (value === undefined) throw new Error(`Missing value for ${a}`); v = s.type === 'number' ? Number(value) : value; if (Number.isNaN(v)) throw new Error(`Invalid number for ${a}: ${value}`); }
    if (s.multiple) (out[key] as unknown[]).push(v); else out[key] = v;
  }
  for (const [k, s] of Object.entries(spec)) if (s.required && out[k] === undefined) throw new Error(`Missing required option --${k}`);
  return out as Parsed<T>;
}
const help = (spec: Record<string, OptSpec>) => Object.entries(spec).map(([k, s]) => `  ${s.alias ? `-${s.alias}, ` : '    '}--${k.padEnd(10)} ${s.describe}${s.default !== undefined ? ` (default: ${s.default})` : ''}`).join('\n');
export function main(): string {
  const spec = { port: { type: 'number', alias: 'p', default: 80, describe: 'Port' }, host: { type: 'string', required: true, describe: 'Host' }, verbose: { type: 'boolean', alias: 'v', describe: 'Verbose' }, tag: { type: 'string', multiple: true, describe: 'Tags' } } as const satisfies Record<string, OptSpec>;
  const run = (line: string) => { try { const a = parse(line.split(' '), spec); return `${a.host}:${a.port + 1} ${a.verbose} [${a.tag.join('|')}] ${a._.length}`; } catch (e) { return (e as Error).message; } };
  return [help(spec), ...['--host=h -p 90 -v --tag a --tag=b x y', '--host h --no-verbose -- --z', '-p', '--host h -p zz', '--nope', '-v'].map(run)].join('\n');
}
