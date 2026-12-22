// Members of a union of classes that override an abstract member, and a registry whose key a call makes.
import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

test('a union of classes reads the members their base declares', t => compareStrings(t, `
abstract class Plugin {
  abstract name: string;
  abstract run(input: string): string;
  abstract get size(): number;
}
class Upper extends Plugin {
  name = 'upper';
  run(i: string) { return i.toUpperCase(); }
  get size() { return 1; }
}
class Rev extends Plugin {
  name = 'rev';
  run(i: string) { return [...i].reverse().join(''); }
  get size() { return 2; }
}
const log: string[] = [];
const registry = { upper: Upper, rev: Rev } as const;
let turn = 0;
function pick(): 'upper' | 'rev' { log.push('pick'); return turn++ % 2 ? 'upper' : 'rev'; }
function either(flag: boolean): Upper | Rev { return flag ? new Upper() : new Rev(); }
export function demo(): string {
  const first = new registry[pick()]();
  const second = new registry[pick()]();
  const mixed = [either(true), either(false)];
  return [first.run('xyz'), second.run('xyz'), first.name, second.size,
    mixed.map(p => p.run('ab') + p.name + p.size).join(), log.join()].join('|');
}
`, ['demo']));
