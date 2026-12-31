// Functions given to function-typed members of objects, which may keep them.
import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

const emitter = declare => `
type Listener = (value: number | string) => void;
interface Emitter { ${declare} emit(value: number | string): void }
function make(): Emitter {
  let all: Listener[] = [];
  return {
    on: (event: string, listener: Listener): (() => void) => { all.push(listener); return () => { all = all.filter(one => one !== listener); }; },
    emit: (value: number | string): void => { for (const one of [...all]) one(value); },
  };
}
export function watch(e: Emitter, listener: () => void): () => void {
  const stops = [e.on('a', listener), e.on('b', listener)];
  return () => { for (const stop of stops) stop(); };
}
export function main(): string {
  const e = make();
  let n = 0;
  const count = (): void => { n++; };
  const stop = watch(e, count);
  e.emit(1);
  const log: string[] = [];
  const note = (value: number | string): void => { log.push(typeof value + value); };
  const end = e.on('c', note);
  e.emit('x'); stop(); e.emit(2); end(); e.emit(3);
  return [n, ...log].join();
}
`;
test('a parameter given to a function property', t => compareStrings(t, emitter('on: (event: string, listener: Listener) => () => void;'), ['main']));
test('a parameter given to a method', t => compareStrings(t, emitter('on(event: string, listener: Listener): () => void;'), ['main']));
