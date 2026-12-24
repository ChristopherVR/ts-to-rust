type Events = { data: string; count: number };
class Emitter<T extends Record<string, unknown>> {
  private listeners: { [K in keyof T]?: ((value: T[K]) => void)[] } = {};
  on<K extends keyof T>(name: K, listener: (value: T[K]) => void): () => void {
    (this.listeners[name] ??= []).push(listener);
    return () => { this.listeners[name] = this.listeners[name]?.filter(l => l !== listener) ?? []; };
  }
  size<K extends keyof T>(name: K): number { return this.listeners[name]?.length ?? 0; }
  emit<K extends keyof T>(name: K, value: T[K]): void { this.listeners[name]?.forEach(l => l(value)); }
}
export function demo(): string {
  const log: string[] = [];
  const e = new Emitter<Events>();
  const off = e.on('data', v => { log.push('d:' + v.length); });
  e.on('count', n => { log.push('c:' + n.toFixed(1)); });
  e.emit('data', 'hi'); e.emit('count', 3); off(); e.emit('data', 'x');
  return log.join() + e.size('data') + e.size('count');
}
