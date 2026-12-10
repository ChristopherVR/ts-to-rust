import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';

const SOURCE = `
type Step = (state: number[], amount: number) => void;

function addTo(state: number[], amount: number): void {
  for (let i = 0; i < state.length; i++) state[i] = (state[i] ?? 0) + amount;
}
function grow(state: number[], amount: number): void {
  state.push(amount);
}
function run(state: number[], step: Step, times: number): void {
  for (let i = 0; i < times; i++) step(state, i);
}
function twice(state: number[], step: Step): void {
  run(state, step, 2);
}

const TABLE: readonly (readonly number[])[] = [[1, 2], [3, 4, 5]];
const SQUARES = Array.from({ length: 6 }, (_, i) => i * i);
const ZEROS = new Array<number>(4).fill(0);

export function steps(): string {
  const state = [1, 2, 3];
  run(state, addTo, 3);
  twice(state, grow);
  const view = state;
  state.push(9);
  const row = TABLE[1]!;
  const words = new Array<string>(2).fill('ab');
  const cubes = Array.from({ length: 4 }, (_, i) => i * i * i);
  return state.join(',') + ';' + view.length + ';' + row.join(',') + ';' + SQUARES.join(',') + ';'
    + ZEROS.join(',') + ';' + words.join('|') + ';' + cubes.join(',');
}
`;

test('function values that change array parameters, aliases and array builders match JavaScript', async t => {
  await compareStrings(t, SOURCE, ['steps']);
});

test('changing function values, aliases and array builders fail closed where they would differ', async t => {
  await rejects(t, [
    ['closure for a changing function type', 'type Step = (s: number[]) => void;\nfunction push(s: number[]): void { s.push(1); }\n'
      + 'function run(s: number[], f: Step): void { f(s); }\nexport function g(): number { const s: number[] = []; run(s, push); run(s, (x) => { x.length; }); return s.length; }',
      /closure for a function type whose functions change a parameter/u],
    ['lent argument used twice', 'type Step = (s: number[], t: number[]) => void;\nfunction push(s: number[], t: number[]): void { s.push(t.length); }\n'
      + 'function run(s: number[], f: Step): void { f(s, s); }\nexport function g(): number { const s: number[] = []; run(s, push); return s.length; }',
      /cannot also be used in another argument/u],
    ['alias write', 'export function g(): number { const xs = [1]; const ys = xs; ys.push(2); return xs.length; }',
      /alias of an array/u],
    ['alias stored', 'export function g(): number { const xs = [1]; const ys = xs; const all = [ys]; return all.length; }',
      /alias of an array/u],
    ['element of Array.from', 'export function g(): number { return Array.from({ length: 2 }, (v, i) => (v === undefined ? i : 0)).length; }',
      /element of Array.from/u],
    ['fill with arrays', 'export function g(): number { return new Array<number[]>(2).fill([]).length; }',
      /supports numbers, booleans and strings/u],
    ['module data changed through a local', 'const TABLE: number[][] = [[1]];\nexport function g(): number { const row = TABLE[0]!; row.push(2); return row.length; }',
      /cannot change|another collection/u],
  ]);
});
