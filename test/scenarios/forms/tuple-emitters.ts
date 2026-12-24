type Ev = { add: [name: string, n: number]; clear: []; done: [ok: boolean] };
class Bus<M extends Record<string, unknown[]>> { private hs: { [K in keyof M]?: ((...args: M[K]) => void)[] } = {}; log: string[] = [];
  on<K extends keyof M & string>(e: K, f: (...args: M[K]) => void): this { (this.hs[e] ??= []).push(f); this.log.push('+' + e); return this; }
  off<K extends keyof M & string>(e: K, f: (...args: M[K]) => void): void { const l = this.hs[e]; if (!l) return; const i = l.indexOf(f); if (i >= 0) l.splice(i, 1); }
  emit<K extends keyof M & string>(e: K, ...args: M[K]): number { let n = 0; for (const h of [...this.hs[e] ?? []]) { h(...args); n++; } this.log.push(e + args.length); return n; }
  size<K extends keyof M>(e: K): number { return this.hs[e]?.length ?? 0; } }
export function run(): string { const b = new Bus<Ev>(); const out: string[] = []; const f = (n: string, k: number): void => { out.push(n + k); if (k > 1) b.off('add', f); }; b.on('add', f).on('add', n => out.push('2' + n)).on('clear', () => out.push('clear')).on('done', ok => { if (!ok) throw new Error('no'); });
  out.push(String(b.emit('add', 'x', 1)), String(b.emit('add', 'y', 2)), String(b.emit('add', 'z', 3)), String(b.emit('clear')), String(b.size('add')), String(b.emit('done', true)));
  try { b.emit('done', false); } catch (e) { out.push((e as Error).message); } return out.join() + b.log.join(); }
