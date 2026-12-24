interface O { type: 'string' | 'number'; alias?: string }
type V<T> = { [K in keyof T]: T[K] extends { type: 'number' } ? number : string };
function parse<T extends Record<string, O>>(spec: T, s: string): V<T> { const out: Record<string, unknown> = {}; for (const k of Object.keys(spec)) out[k] = spec[k]!.type === 'number' ? Number(s) : s; return out as V<T>; }
export function a(): string {
  const r = parse({ port: { type: 'number', alias: 'p' }, host: { type: 'string' } }, '12');
  return (r.port + 1) + r.host + JSON.stringify(r);
}
