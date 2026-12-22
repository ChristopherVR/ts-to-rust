// Typed event emitters: a field mapping each event name to its listeners, over generic keys.
import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

test('a generic emitter with a mapped listener field', t => compareStrings(t, `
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
`, ['demo']));

test('a bus over an event map, with unsubscribe', t => compareStrings(t, `
type Handler<T> = (payload: T) => void;
interface EventMap { open: { id: number }; close: { reason: string } }
class Bus {
  private handlers: Partial<{ [K in keyof EventMap]: Handler<EventMap[K]>[] }> = {};
  subscribe<K extends keyof EventMap>(key: K, handler: Handler<EventMap[K]>): () => void {
    const list = (this.handlers[key] ?? []) as Handler<EventMap[K]>[];
    list.push(handler);
    this.handlers[key] = list as any;
    return () => {
      const i = list.indexOf(handler);
      if (i >= 0) list.splice(i, 1);
    };
  }
  publish<K extends keyof EventMap>(key: K, payload: EventMap[K]): void {
    this.handlers[key]?.forEach(h => h(payload));
  }
}
export function demo(): string {
  const bus = new Bus();
  const seen: string[] = [];
  const off = bus.subscribe('open', p => seen.push('o' + p.id));
  bus.subscribe('close', p => seen.push('c' + p.reason));
  bus.publish('open', { id: 1 });
  off();
  bus.publish('open', { id: 2 });
  bus.publish('close', { reason: 'bye' });
  return seen.join();
}
`, ['demo']));
