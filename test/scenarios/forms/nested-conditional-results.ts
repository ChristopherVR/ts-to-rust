type Spec = Record<string, { type: 'string' | 'number' | 'boolean'; default?: unknown; many?: boolean }>;
type Val<O> = O extends { many: true } ? Base<O>[] : Base<O>;
type Base<O> = O extends { type: 'number' } ? number : O extends { type: 'boolean' } ? boolean : string;
type Args<S extends Spec> = { [K in keyof S]: Val<S[K]> };
function parse<const S extends Spec>(argv: string[], spec: S): Args<S> {
  const out: Record<string, unknown> = {};
  for (const [k, o] of Object.entries(spec)) if (o.many) out[k] = []; else if (o.default !== undefined) out[k] = o.default;
  for (let i = 0; i < argv.length; i++) { const k = argv[i]!.slice(2); const o = spec[k]; if (!o) throw new Error('unknown ' + k);
    const v = o.type === 'boolean' ? true : o.type === 'number' ? Number(argv[++i]) : argv[++i]!; if (o.many) (out[k] as unknown[]).push(v); else out[k] = v; }
  return out as Args<S>;
}
export function a(): string { const r = parse(['--port', '80', '--v', '--tag', 'x', '--tag', 'y'], { port: { type: 'number' }, v: { type: 'boolean', default: false }, tag: { type: 'string', many: true }, host: { type: 'string', default: 'local' } });
  return (r.port + 1) + String(r.v) + r.tag.map(t => t.toUpperCase()).join() + r.host.length + JSON.stringify(r); }
export function b(): string { try { parse(['--nope'], { a: { type: 'string' } }); return 'no'; } catch (e) { return (e as Error).message; } }
