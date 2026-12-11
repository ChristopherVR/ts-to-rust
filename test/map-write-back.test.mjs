// `const list = m.get(k) ?? []; list.push(x); m.set(k, list);`: the local is a copy that the set
// writes back, which is exact when nothing in between can observe the map. Compared with Node.
import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

const SOURCE = `
interface Hit { edge: number; t: number; }

export function grouped(): string {
  const hits: Hit[] = [{ edge: 2, t: 0.5 }, { edge: 0, t: 0.25 }, { edge: 2, t: 0.125 }, { edge: 1, t: 1 }, { edge: 2, t: 0.75 }];
  const byEdge = new Map<number, Array<{ t: number }>>();
  for (const hit of hits) {
    const list = byEdge.get(hit.edge) ?? [];
    list.push({ t: hit.t });
    if (list.length > 2) list.push({ t: -1 });
    byEdge.set(hit.edge, list);
  }
  const out: string[] = [];
  for (const [edge, list] of byEdge) out.push(edge + ':' + list.map(item => item.t).join(','));
  return out.join(' ');
}

export function words(): string {
  const text = 'a bb cc d eee ff g';
  const byLength = new Map<number, string[]>();
  for (const word of text.split(' ')) {
    const n = word.length;
    const bucket = byLength.get(n) ?? [];
    if (bucket.length > 1) bucket.push(bucket[0] + '!');
    bucket.push(word);
    byLength.set(n, bucket);
  }
  const seen = new Map<string, Set<number>>();
  for (const word of ['x', 'y', 'x', 'x']) {
    const positions = seen.get(word) ?? new Set<number>();
    positions.add(positions.size);
    seen.set(word, positions);
  }
  const out: string[] = [];
  for (const [n, list] of byLength) out.push(n + '=' + list.join('/'));
  for (const [w, s] of seen) out.push(w + [...s].join(''));
  return out.join(' ');
}
`;

test('a map entry copied, changed and set back matches JavaScript', async t => {
  await compareStrings(t, SOURCE, ['grouped', 'words']);
});

// Where JavaScript would show the sharing (no set, a read between, an early return, a changed
// key, a use after the set, a callee that changes it), the arrays become shared handles:
// test/shared-collections.test.mjs.
