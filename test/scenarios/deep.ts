type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K] };
interface Config { server: { host: string; port: number; tls: { enabled: boolean; cert: string } }; log: { level: 'debug' | 'info'; file: string }; name: string }
const isPlain = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
function deepMerge<T extends object>(base: T, over: DeepPartial<T>): T {
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(over)) { const cur = out[k]; out[k] = isPlain(v) && isPlain(cur) ? deepMerge(cur, v) : v === undefined ? cur : v; }
  return out as T;
}
function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a), kb = Object.keys(b);
  return ka.length === kb.length && ka.every(k => Object.hasOwn(b, k) && deepEqual((a as any)[k], (b as any)[k]));
}
const defaults: Config = { server: { host: 'localhost', port: 80, tls: { enabled: false, cert: '' } }, log: { level: 'info', file: 'out.log' }, name: 'app' };
export function main(): string {
  const c = deepMerge(defaults, { server: { port: 8080, tls: { enabled: true } }, log: { level: 'debug' } });
  return [JSON.stringify(c), c.server.tls.enabled, defaults.server.port, deepEqual(c, defaults), deepEqual({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] })].join('\n');
}
