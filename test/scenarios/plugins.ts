interface Plugin { name: string; version?: string; setup?(api: Api): void; transform?: (code: string, id: string) => string | null; [extra: string]: unknown }
interface Api { hook(name: 'start' | 'end', fn: () => void): void; warn(m: string): void }
class Bundler {
  private hooks = { start: [] as (() => void)[], end: [] as (() => void)[] }; warnings: string[] = [];
  constructor(private plugins: Plugin[]) { for (const p of plugins) p.setup?.({ hook: (n, f) => { this.hooks[n].push(f); }, warn: m => { this.warnings.push(`[${p.name}] ${m}`); } }); }
  build(files: Record<string, string>): Record<string, string> { this.hooks.start.forEach(f => f()); const out: Record<string, string> = {}; for (const [id, src] of Object.entries(files)) { let code = src; for (const p of this.plugins) { const r = p.transform?.(code, id); if (r != null) code = r; } out[id] = code; } this.hooks.end.forEach(f => f()); return out; }
}
export function main(): string {
  const log: string[] = [];
  const upper: Plugin = { name: 'upper', transform: (c, id) => id.endsWith('.txt') ? c.toUpperCase() : null };
  const banner = (text: string): Plugin => ({ name: 'banner', version: '1.0', setup(api) { api.hook('start', () => log.push('start')); api.hook('end', () => log.push('end')); if (!text) api.warn('empty'); }, transform: c => `/*${text}*/${c}` });
  const b = new Bundler([upper, banner('hi'), banner('')]);
  return JSON.stringify(b.build({ 'a.txt': 'abc', 'b.js': 'let x' })) + log + b.warnings;
}
