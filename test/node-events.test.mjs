// node:events' EventEmitter and once (src/node-events.mjs), compared with Node.js.
import test from 'node:test';
import { rejects } from './support/compare.mjs';
import { matchesNode } from './support/host.mjs';

test('listeners run in Node.js\'s order, also when they change the list being emitted', t => matchesNode(t, `
  import { EventEmitter } from 'node:events';

  export function order(): string {
    const log: string[] = [];
    const bus = new EventEmitter();
    const late = (value: number): void => { log.push('late' + value); };
    const second = (value: number): void => { log.push('second' + value); };
    const first = (value: number): void => {
      log.push('first' + value);
      bus.on('tick', late);
      bus.off('tick', second);
    };
    bus.on('tick', first);
    bus.on('tick', second);
    bus.prependListener('tick', () => { log.push('prepended'); });
    log.push(String(bus.emit('tick', 1)));
    bus.off('tick', first);
    log.push(String(bus.emit('tick', 2)));
    log.push(String(bus.emit('missing')));
    return log.join(' ') + ' ' + bus.listenerCount('tick');
  }

  export function once(): string {
    const log: string[] = [];
    const bus = new EventEmitter();
    let depth = 0;
    const reenter = (): void => {
      log.push('reenter ' + depth);
      if (depth++ === 0) bus.emit('go');
    };
    bus.once('go', reenter);
    bus.on('go', () => { log.push('always'); });
    bus.prependOnceListener('go', () => { log.push('pre'); });
    bus.emit('go');
    bus.emit('go');
    const stop = (): void => { log.push('never'); };
    bus.once('stop', stop);
    bus.removeListener('stop', stop);
    bus.emit('stop');
    return log.join(',') + ' ' + bus.listenerCount('go') + ' ' + bus.listenerCount('stop');
  }

  export function duplicates(): string {
    const log: string[] = [];
    const bus = new EventEmitter();
    let calls = 0;
    const add = (n: number): void => { calls += n; };
    bus.on('a', add).on('a', add).on('b', (name: string) => { log.push('b ' + name); });
    bus.on('c', () => { log.push('c'); });
    log.push(bus.eventNames().join('|'));
    bus.off('a', add);
    bus.emit('a', 5);
    log.push(String(calls));
    bus.off('a', add);
    log.push(bus.eventNames().join('|'));
    bus.on('a', add);
    log.push(bus.eventNames().join('|'));
    bus.removeAllListeners('b');
    log.push(String(bus.emit('b', 'x')), bus.eventNames().join('|'));
    bus.removeAllListeners();
    log.push('[' + bus.eventNames().join('|') + ']', String(bus.getMaxListeners()));
    return log.join(' ');
  }

  export function errors(): string {
    const log: string[] = [];
    const bus = new EventEmitter();
    try {
      bus.emit('error', new TypeError('nobody listens'));
    } catch (error) {
      log.push(error instanceof TypeError ? error.message : 'other');
    }
    const handle = (error: Error): void => { log.push('handled ' + error.message); };
    bus.on('error', handle);
    bus.emit('error', new Error('heard'));
    return log.join(', ');
  }
`));

test('classes extending EventEmitter, once() and async listeners', t => matchesNode(t, `
  import { EventEmitter, once } from 'node:events';

  interface Job { id: number; name: string }

  class Queue extends EventEmitter {
    private pending: Job[] = [];
    constructor(readonly label: string) { super(); }
    push(job: Job): void {
      this.pending.push(job);
      this.emit('queued', job, this.pending.length);
    }
    run(): void {
      for (const job of this.pending.splice(0)) this.emit('done', job.id);
      this.emit('idle');
    }
  }

  class Logged extends Queue {
    readonly lines: string[] = [];
    constructor() {
      super('logged');
      this.on('queued', (job: Job, size: number) => { this.lines.push('queued ' + job.name + ' ' + size); });
      this.on('done', (id: number) => this.lines.push('done ' + id));
    }
  }

  export function classes(): string {
    const queue = new Logged();
    const other = new Logged();
    let idle = 0;
    queue.on('idle', () => idle++);
    queue.push({ id: 1, name: 'build' });
    queue.push({ id: 2, name: 'test' });
    queue.run();
    other.run();
    return queue.lines.join(';') + ' ' + idle + ' ' + other.lines.length + ' ' + queue.label;
  }

  function later(emitter: Queue, id: number): void {
    setTimeout(() => emitter.emit('done', id), 2);
  }

  export async function waiting(): Promise<string> {
    const queue = new Queue('wait');
    later(queue, 7);
    const [id] = await once(queue, 'done');
    setTimeout(() => queue.emit('error', new Error('boom')), 1);
    try {
      await once(queue, 'done');
    } catch (error) {
      return id + ' ' + (error as Error).message + ' ' + queue.listenerCount('done') + queue.listenerCount('error');
    }
    return 'resolved';
  }

  export async function asyncListeners(): Promise<string> {
    const log: string[] = [];
    const bus = new EventEmitter();
    bus.on('save', async (name: string) => {
      log.push('start ' + name);
      await Promise.resolve();
      log.push('saved ' + name);
    });
    bus.on('save', (name: string) => log.push('second ' + name));
    bus.emit('save', 'a');
    log.push('emitted');
    await new Promise<void>(resolve => setTimeout(resolve, 1));
    return log.join(', ');
  }

  export function warning(): string {
    const bus = new EventEmitter();
    let total = 0;
    for (let i = 0; i < 12; i++) bus.on('many', () => { total++; });
    bus.emit('many');
    return String(total);
  }
`));

test('uses of emitters the compiled program cannot reproduce are refused', t => rejects(t, [
  ['a computed event name', `import { EventEmitter } from 'node:events';
    export function f(name: string): boolean { return new EventEmitter().emit(name); }`, /event name of emit must be a string literal/u],
  ['printing an emitter', `import { EventEmitter } from 'node:events';
    export function f(): void { console.log(new EventEmitter()); }`, /printing, serializing or enumerating an emitter/u],
  ['listeners that disagree', `import { EventEmitter } from 'node:events';
    export function f(): void {
      const bus = new EventEmitter();
      bus.on('x', (value: number) => { console.log(value); });
      bus.emit('x', 'text');
    }`, /do not agree on its argument 1/u],
  ['this in a function listener', `import { EventEmitter } from 'node:events';
    export function f(): void {
      const bus = new EventEmitter();
      bus.on('x', function () { console.log(this); });
    }`, /may not use this|implicitly has type/u],
  ['the newListener event', `import { EventEmitter } from 'node:events';
    export function f(): void { new EventEmitter().on('newListener', () => {}); }`, /'newListener' event is not supported/u],
  ['off of an adapted listener', `import { EventEmitter } from 'node:events';
    export function f(): void {
      const bus = new EventEmitter();
      const count = (): number => 1;
      bus.on('x', count);
      bus.off('x', count);
    }`, /must be this very function/u],
]));
