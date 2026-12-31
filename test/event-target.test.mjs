import assert from 'node:assert/strict';
import test from 'node:test';
import { matchesNode, workspace } from './support/host.mjs';

test('Event and EventTarget listeners, deduplication, once, cancelable and stopImmediatePropagation match Node.js', async t => {
  await matchesNode(t, `
export function run(): string {
  const out: string[] = [];
  const e1 = new Event('ping');
  e1.preventDefault();
  out.push([e1.type, e1.bubbles, e1.cancelable, e1.composed, e1.defaultPrevented, e1.eventPhase, e1.isTrusted, e1.target === null, e1.currentTarget === null, typeof e1.timeStamp].join(':'));

  const et = new EventTarget();
  const log: string[] = [];
  const onPing = (ev: Event): void => {
    log.push('fn:' + ev.type + ':' + (ev.target === et) + ':' + (ev.currentTarget === et) + ':' + ev.eventPhase + ':' + ev.composedPath().length);
  };
  et.addEventListener('ping', onPing);
  et.addEventListener('ping', onPing); // duplicate ignored
  et.addEventListener('ping', null);
  et.addEventListener('ping', () => { log.push('once'); }, { once: true });

  const name = 'pi' + 'ng'; // dynamic event name
  out.push(String(et.dispatchEvent(new Event(name))));
  out.push(String(et.dispatchEvent(new Event('ping'))));
  et.removeEventListener('ping', onPing);
  et.dispatchEvent(new Event('ping'));
  out.push(log.join(','));

  // cancelable + preventDefault
  const et2 = new EventTarget();
  et2.addEventListener('save', (ev: Event) => { ev.preventDefault(); });
  const c1 = new Event('save', { cancelable: true });
  const c2 = new Event('save');
  out.push([et2.dispatchEvent(c1), c1.defaultPrevented, et2.dispatchEvent(c2), c2.defaultPrevented].join(':'));

  // stopImmediatePropagation
  const et3 = new EventTarget();
  const stopLog: string[] = [];
  et3.addEventListener('stop', (ev: Event) => { stopLog.push('1'); ev.stopImmediatePropagation(); });
  et3.addEventListener('stop', () => { stopLog.push('2'); });
  et3.dispatchEvent(new Event('stop'));
  out.push(stopLog.join(','));

  return out.join('|');
}
`);
});

test('EventTarget supports AbortSignal option and handleEvent objects as Node.js does', async t => {
  await matchesNode(t, `
export function run(): string {
  const et = new EventTarget();
  const log: string[] = [];

  const ac = new AbortController();
  et.addEventListener('tick', () => { log.push('a'); }, { signal: ac.signal });
  et.dispatchEvent(new Event('tick'));
  ac.abort();
  et.dispatchEvent(new Event('tick'));
  // pre-aborted signal
  et.addEventListener('tick', () => { log.push('never'); }, { signal: ac.signal });
  et.dispatchEvent(new Event('tick'));

  // handleEvent listener object
  const obj: EventListenerObject = {
    handleEvent(ev: Event): void {
      log.push('obj:' + ev.type);
    },
  };
  et.addEventListener('h', obj);
  et.addEventListener('h', obj); // duplicate ignored
  et.dispatchEvent(new Event('h'));
  et.removeEventListener('h', obj);
  et.dispatchEvent(new Event('h'));

  return log.join('|');
}
`);
});

test('CustomEvent and subclasses of EventTarget and Event match Node.js', async t => {
  await matchesNode(t, `
class PingEvent extends Event {
  readonly seq: number;
  constructor(seq: number) {
    super('ping', { cancelable: true });
    this.seq = seq;
  }
}

class Bus extends EventTarget {
  readonly name: string;
  constructor(name: string) {
    super();
    this.name = name;
  }
  send(seq: number): boolean {
    return this.dispatchEvent(new PingEvent(seq));
  }
}

export function run(): string {
  const out: string[] = [];
  const bus = new Bus('main');
  out.push(String(bus instanceof EventTarget));
  bus.addEventListener('ping', (ev: Event) => {
    if (ev instanceof PingEvent) {
      out.push('ping:' + ev.seq + ':' + (ev.target === bus));
      if (ev.seq === 2) ev.preventDefault();
    }
  });
  out.push(String(bus.send(1)));
  out.push(String(bus.send(2)));

  const ce = new CustomEvent<number>('count', { detail: 42, cancelable: true });
  out.push([ce.type, ce.detail, ce instanceof Event, ce instanceof CustomEvent].join(':'));
  let seen = 0;
  bus.addEventListener('count', (ev: Event) => {
    if (ev instanceof CustomEvent) {
      seen = (ev as CustomEvent<number>).detail;
    }
  });
  bus.dispatchEvent(ce);
  out.push('seen:' + seen);

  return out.join('|');
}
`);
});

test('multiple CustomEvent<T> types, default detail, constants and re-entrant dispatch match Node.js', async t => {
  await matchesNode(t, `
interface Payload { id: number; tag: string; }

export function run(): string {
  const out: string[] = [];
  out.push([Event.NONE, Event.CAPTURING_PHASE, Event.AT_TARGET, Event.BUBBLING_PHASE].join(','));

  const et = new EventTarget();
  et.addEventListener('num', (ev: Event) => {
    if (ev instanceof CustomEvent) out.push('num:' + (ev as CustomEvent<number>).detail);
  });
  et.addEventListener('str', (ev: Event) => {
    if (ev instanceof CustomEvent) out.push('str:' + (ev as CustomEvent<string>).detail);
  });
  et.addEventListener('obj', (ev: Event) => {
    if (ev instanceof CustomEvent) {
      const p = (ev as CustomEvent<Payload>).detail;
      out.push('obj:' + p.id + ':' + p.tag);
    }
  });
  et.addEventListener('empty', (ev: Event) => {
    if (ev instanceof CustomEvent) {
      out.push('empty:' + String((ev as CustomEvent<null>).detail === null));
    }
  });

  et.dispatchEvent(new CustomEvent<number>('num', { detail: 7 }));
  et.dispatchEvent(new CustomEvent<string>('str', { detail: 'hi' }));
  et.dispatchEvent(new CustomEvent<Payload>('obj', { detail: { id: 3, tag: 'ok' } }));
  et.dispatchEvent(new CustomEvent<null>('empty'));

  // Re-entrant dispatch throws
  const re = new Event('re');
  et.addEventListener('re', (ev: Event) => {
    try {
      et.dispatchEvent(ev);
      out.push('unexpected');
    } catch (err) {
      out.push(err instanceof Error ? 'reentrant-threw' : 'other');
    }
  });
  et.dispatchEvent(re);

  return out.join('|');
}
`);
});

test('a module that only names the event types converts', t => {
  const space = workspace(t);
  space.write('entry.ts', `
export function describe(event: Event): string { return event.type + String(event.cancelable); }
export function listen(target: EventTarget): void {
  target.addEventListener('ping', (event: Event) => { console.log(event.type); });
}
`);
  const result = space.compile();
  assert.equal(result.status, 0, result.stderr);
});

test('a module whose events come from the browser keeps their types', t => {
  const space = workspace(t);
  space.write('drag.ts', `
export function indexAfterDrop(from: number, slot: number): number { return slot > from ? slot - 1 : slot; }
export function drag(area: HTMLElement): () => void {
  const stop = (event: Event) => event.stopPropagation();
  const down = (event: PointerEvent) => { (event.target as Element).closest?.<HTMLElement>('.tab')?.focus(); };
  area.addEventListener('click', stop, { capture: true, once: true });
  area.addEventListener('pointerdown', down);
  return () => area.removeEventListener('click', stop, true);
}
`);
  space.write('entry.ts', "export { indexAfterDrop } from './drag';\n");
  const result = space.compile();
  assert.equal(result.status, 0, result.stderr);
});
