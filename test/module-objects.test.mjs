// Module constants holding objects whose fields change while another binding, collection or
// object holds them: every name reaches the one object, as in Node.js.
import assert from 'node:assert/strict';
import test from 'node:test';
import { compareStrings, success, workspace } from './support/compare.mjs';
import { matchesNode } from './support/host.mjs';

test('counters and settings objects that functions change', t => compareStrings(t, `const stats = { hits: 0, misses: 0, nested: { deep: 1 } };
    const config = { retries: 3, tags: ['a'] };
    export const limits = { max: 10 };
    export function run(): string {
      stats.hits++; stats.nested.deep += 2; config.retries--; limits.max *= 2;
      return JSON.stringify(stats) + config.retries + config.tags.join() + limits.max;
    }`, ['run', 'run']));

test('aliases of module objects, and objects other constants hold', t => compareStrings(t, `
  interface Player { x: number; name: string }
  const state = { score: 0, player: { x: 0, name: 'p1' }, enemies: [{ hp: 3 }, { hp: 5 }] };
  const player = state.player;
  const boss = state.enemies[1]!;
  const one = { n: 1 };
  const list = [one, one];
  const box = { inner: one };
  const [head, tail] = [{ x: 1, name: 'h' }, { x: 2, name: 't' }] as Player[];
  one.n = 2;
  function move(p: Player): void { p.x += 1; }
  export function step(): string {
    move(player); move(head!); boss.hp -= 1; state.score += 10; list[0]!.n += 5; box.inner.n += 1;
    state.player.name = 'p' + state.score;
    return JSON.stringify(state) + player.name + boss.hp + one.n + JSON.stringify(list) + box.inner.n + head!.x + tail!.x
      + (list[0] === list[1]) + (box.inner === one) + (player === state.player);
  }
  export function replace(): string {
    state.player = { x: 100, name: 'new' };
    return state.player.x + ':' + player.x + (player === state.player);
  }`, ['step', 'replace', 'step']));

test('records in literal module arrays and objects whose fields change', t => compareStrings(t, `
  const recs = [{ n: 1 }, { n: 10 }];
  const table = { rows: [{ n: 5 }], first: { n: 7 } };
  export function change(): string {
    recs[0]!.n += 1;
    const first = recs[0]!;
    first.n *= 2;
    return [recs[0]!.n, recs.map(x => x.n).join(), JSON.stringify(recs)].join(' ');
  }
  export function rows(): string { table.rows[0]!.n++; table.first.n++; return JSON.stringify(table) + change(); }`,
  ['change', 'rows', 'change']));

test('records made by functions while the modules load, and top-level changes', t => matchesNode(t, `
  interface Account { id: string; balance: number; history: string[] }
  const accounts: Record<string, Account> = {};
  function open(id: string, balance: number): Account {
    const account: Account = { id, balance, history: [] };
    accounts[id] = account;
    return account;
  }
  function transfer(from: Account, to: Account, amount: number): void {
    if (from.balance < amount) throw new Error('insufficient funds');
    from.balance -= amount;
    to.balance += amount;
    from.history.push('-' + amount);
    to.history.push('+' + amount);
  }
  const alice = open('alice', 100);
  const bob = open('bob', 20);
  transfer(alice, bob, 30);
  console.log('loaded', alice.balance, accounts['alice']!.balance, bob.history);
  export function run(): string {
    let message = '';
    try { transfer(bob, alice, 500); } catch (e) { message = (e as Error).message; }
    transfer(bob, alice, 5);
    return JSON.stringify(accounts) + alice.balance + message;
  }`));

test('objects of imported modules that the importer collects and changes', t => compareStrings(t, `
  import alpha from './alpha';
  import beta, { registry } from './beta';
  import type { Plugin } from './types';
  const plugins: Plugin[] = [alpha, beta];
  for (const plugin of plugins) plugin.enabled = true;
  beta.enabled = false;
  export function run(): string {
    registry.current.count += 1;
    return plugins.filter(p => p.enabled).map(p => p.apply('in')).join() + plugins.map(p => p.name + p.enabled).join()
      + registry.current.count + registry.all[0]!.count;
  }`, ['run', 'run'], {
  'types.ts': 'export interface Plugin { name: string; enabled: boolean; apply(input: string): string }',
  'alpha.ts': `import type { Plugin } from './types';
    const alpha: Plugin = { name: 'alpha', enabled: false, apply: input => 'alpha(' + input + ')' };
    export default alpha;`,
  'beta.ts': `import type { Plugin } from './types';
    const beta: Plugin = { name: 'beta', enabled: false, apply: input => 'beta(' + input + ')' };
    export default beta;
    const entry = { count: 0 };
    export const registry = { current: entry, all: [entry] };`,
}));

test('a literal constant of changed records has no init()', t => {
  const space = workspace(t);
  space.write('entry.ts', `const stats = { hits: 0 };
    export function run(): string { stats.hits++; return String(stats.hits); }`);
  success(space.compile());
  assert.doesNotMatch(space.read('generated.rs'), /pub fn init\(/u);
});
