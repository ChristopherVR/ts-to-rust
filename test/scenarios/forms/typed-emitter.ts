
type Events = { data: string; count: number; done: undefined };
class Emitter<T extends Record<string, unknown>> {
  private listeners: { [K in keyof T]?: ((value: T[K]) => void)[] } = {};
  on<K extends keyof T>(name: K, listener: (value: T[K]) => void): void {
    (this.listeners[name] ??= []).push(listener);
  }
  emit<K extends keyof T>(name: K, value: T[K]): number {
    const list = this.listeners[name] ?? [];
    for (const l of list) l(value);
    return list.length;
  }
}
export function demo(): string {
  const log: string[] = [];
  const e = new Emitter<Events>();
  log.push('before ' + e.emit('data', 'none'));
  e.on('data', v => log.push('data:' + v.toUpperCase()));
  e.on('count', n => log.push('count:' + n.toFixed(1)));
  e.on('done', () => log.push('done'));
  e.on('data', v => log.push('again:' + v));
  const n = e.emit('data', 'hi');
  e.emit('count', 3);
  e.emit('done', undefined);
  return log.join(',') + ' ' + n;
}
