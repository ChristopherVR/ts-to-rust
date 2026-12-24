type EventMap = { login: [user: string, at: number]; logout: [user: string]; error: [Error] };
class TypedEmitter<M extends Record<string, unknown[]>> {
  private handlers: { [K in keyof M]?: Array<(...args: M[K]) => void> } = {};
  on<K extends keyof M>(event: K, fn: (...args: M[K]) => void): () => void {
    (this.handlers[event] ??= []).push(fn);
    return () => { this.handlers[event] = this.handlers[event]?.filter(h => h !== fn); };
  }
  once<K extends keyof M>(event: K, fn: (...args: M[K]) => void): void { const off = this.on(event, (...args) => { off(); fn(...args); }); }
  emit<K extends keyof M>(event: K, ...args: M[K]): boolean { const hs = this.handlers[event]; if (!hs?.length) return false; for (const h of [...hs]) h(...args); return true; }
}
export function main(): string {
  const out: string[] = []; const em = new TypedEmitter<EventMap>();
  const off = em.on('login', (u, at) => out.push(`login ${u}@${at}`));
  em.once('login', u => out.push(`once ${u}`));
  em.on('error', e => out.push(e.message));
  em.emit('login', 'ann', 5); em.emit('login', 'bob', 6); off();
  out.push(String(em.emit('login', 'cat', 7)), String(em.emit('logout', 'ann')), String(em.emit('error', new Error('boom'))));
  return out.join('\n');
}
