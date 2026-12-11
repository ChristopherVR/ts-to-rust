import { test } from 'node:test';
import { compareAwaited } from './support/compare.mjs';

// `break label` and `continue label` on every loop kind, labelled blocks, and labelled jumps
// leaving `try` blocks with `finally`.
const SOURCE = `
export function grid(): string {
  const out: string[] = [];
  outer: for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) {
      if (j === 2) continue outer;
      if (i === 3) break outer;
      out.push(i + ':' + j);
    }
    out.push('never');
  }
  return out.join(' ');
}
export function whiles(): string {
  const out: string[] = [];
  let i = 0;
  rows: while (i < 5) {
    i++;
    let j = 0;
    while (true) {
      j++;
      if (j > i) continue rows;
      if (i * j === 6) break rows;
      out.push(String(i * j));
    }
  }
  return out.join(',') + '|' + i;
}
export function doWhile(): string {
  const out: string[] = [];
  let n = 0;
  again: do {
    n++;
    for (const x of [1, 2, 3]) {
      if (x === n) continue again;
      out.push(n + '' + x);
    }
  } while (n < 4);
  return out.join(' ');
}
export function ofArrays(): string {
  const words = ['ab', 'cd', 'ef'];
  const out: string[] = [];
  scan: for (const word of words) {
    for (const ch of word) {
      if (ch === 'd') continue scan;
      if (ch === 'f') break scan;
      out.push(ch);
    }
    out.push('/');
  }
  return out.join('');
}
export function ofMaps(): string {
  const m = new Map<string, number[]>([['a', [1, 2]], ['b', [3, 4]], ['c', [5]]]);
  const s = new Set<number>([7, 8, 9]);
  const out: string[] = [];
  entries: for (const [k, values] of m) {
    for (const v of values) {
      if (v === 2) continue entries;
      if (v === 5) break entries;
      out.push(k + v);
    }
  }
  members: for (const v of s) {
    let k = 0;
    while (k < 3) {
      k++;
      if (v === 8) continue members;
      if (v === 9 && k === 2) break members;
      out.push(v + '.' + k);
    }
  }
  return out.join(' ');
}
export function forIn(): string {
  const d: Record<string, number> = { x: 1, y: 2, z: 3 };
  const out: string[] = [];
  keys: for (const k in d) {
    for (let i = 0; i < 3; i++) {
      if (i === d[k]) continue keys;
      out.push(k + i);
    }
  }
  return out.join(' ');
}
function* count(n: number): Generator<number> {
  for (let i = 0; i < n; i++) yield i;
}
export function iterators(): string {
  const out: string[] = [];
  steps: for (const a of count(4)) {
    for (const b of count(4)) {
      if (b > a) continue steps;
      if (a === 3) break steps;
      out.push(a + '' + b);
    }
  }
  return out.join(' ');
}
export function blocks(): string {
  const out: string[] = [];
  for (let i = 0; i < 4; i++) {
    check: {
      if (i === 1) break check;
      if (i === 3) continue;
      out.push('in' + i);
    }
    out.push('after' + i);
  }
  done: {
    out.push('x');
    if (out.length > 1) break done;
    out.push('unreached');
  }
  return out.join(' ');
}
export function switches(): string {
  const out: string[] = [];
  loop: for (let i = 0; i < 6; i++) {
    const k = i % 3;
    switch (k) {
      case 0:
        out.push('zero');
        continue loop;
      case 1:
        if (i > 3) break loop;
        out.push('one');
        break;
      default:
        out.push('two');
    }
    out.push('end' + i);
  }
  return out.join(' ');
}
export function finallies(): string {
  const out: string[] = [];
  outer: for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 3; j++) {
      try {
        if (j === 1) continue outer;
        if (i === 2) break outer;
        out.push(i + '' + j);
      } finally {
        out.push('f');
      }
    }
  }
  block: {
    try {
      try {
        out.push('t');
        break block;
      } finally {
        out.push('inner');
      }
    } finally {
      out.push('outer');
    }
  }
  return out.join(' ');
}
function find(rows: number[][], target: number): string {
  let found = 'none';
  search: for (let r = 0; r < rows.length; r++) {
    for (let c = 0; c < rows[r]!.length; c++) {
      if (rows[r]![c] === target) {
        found = r + ',' + c;
        break search;
      }
    }
  }
  return found;
}
export function searches(): string {
  const rows = [[1, 2], [3, 4], [5, 6]];
  return [find(rows, 4), find(rows, 6), find(rows, 9)].join(' ');
}
export function nestedLabels(): string {
  const out: string[] = [];
  a: b: for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      if (j === 1) continue b;
      if (i === 2) break a;
      out.push(i + '' + j);
    }
  }
  return out.join(' ');
}
function* pairs(n: number): Generator<string> {
  outer: for (let i = 0; i < n; i++) {
    let j = 0;
    while (j < n) {
      j++;
      if (j > i) continue outer;
      if (i + j > 4) break outer;
      yield i + '' + j;
    }
  }
  yield 'end';
}
export function generators(): string {
  return [...pairs(5)].join(' ');
}
async function tick(n: number): Promise<number> { return n; }
export async function asyncs(): Promise<string> {
  const out: string[] = [];
  outer: for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      if (j > i) continue outer;
      out.push(String(await tick(i * 10 + j)));
    }
  }
  return out.join(' ');
}
`;

test('labelled loop control matches JavaScript', async t => {
  await compareAwaited(t, SOURCE, ['grid', 'whiles', 'doWhile', 'ofArrays', 'ofMaps', 'forIn', 'iterators',
    'blocks', 'switches', 'finallies', 'searches', 'nestedLabels', 'generators', 'asyncs']);
});
