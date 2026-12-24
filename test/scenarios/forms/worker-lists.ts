const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length); let next = 0;
  const worker = async () => { while (next < items.length) { const i = next++; results[i] = await fn(items[i]!, i); } };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}
async function m2(items: string[], fn: (s: string) => Promise<number>): Promise<number[]> { const out: number[] = []; await Promise.all(items.map(async (s, i) => { out[i] = await fn(s); })); return out; }
export async function main(): Promise<string> { const a = await mapLimit([5, 1, 3], 2, async (x, i) => { await sleep(x); return x * 10 + i; }); const b = await mapLimit(['p', 'qq'], 5, async s => s.toUpperCase());
  const c = await m2(['a', 'bb', 'ccc'], async s => { await sleep(5 - s.length); return s.length; }); return JSON.stringify([a, b, c]) + a.reduce((x, y) => x + y, 0) + b.map(x => x.length).join(); }
