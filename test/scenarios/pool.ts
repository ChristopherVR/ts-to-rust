const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length); let next = 0;
  const worker = async () => { while (next < items.length) { const i = next++; results[i] = await fn(items[i]!, i); } };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}
class Semaphore {
  private queue: Array<() => void> = []; private active = 0; max = 0;
  constructor(private readonly n: number) {}
  async acquire(): Promise<() => void> {
    if (this.active >= this.n) await new Promise<void>(resolve => this.queue.push(resolve));
    this.active++; this.max = Math.max(this.max, this.active);
    let released = false;
    return () => { if (released) return; released = true; this.active--; this.queue.shift()?.(); };
  }
  async run<T>(fn: () => Promise<T>): Promise<T> { const release = await this.acquire(); try { return await fn(); } finally { release(); } }
}
async function retry<T>(fn: (attempt: number) => Promise<T>, { retries = 3, base = 1 }: { retries?: number; base?: number } = {}): Promise<T> {
  let last: unknown;
  for (let a = 0; a <= retries; a++) { try { return await fn(a); } catch (e) { last = e; if (a < retries) await sleep(base * 2 ** a); } }
  throw last;
}
export async function main(): Promise<string> {
  const out: string[] = [];
  out.push((await mapLimit([5, 1, 3], 2, async (x, i) => { await sleep(x); return x * 10 + i; })).join());
  const sem = new Semaphore(2);
  out.push((await Promise.all(['a', 'b', 'c', 'd'].map(s => sem.run(async () => { await sleep(1); return s.toUpperCase(); })))).join(''), String(sem.max));
  out.push(await retry(async a => { if (a < 2) throw new Error('flaky'); return `ok after ${a}`; }));
  try { await retry(async () => { throw new RangeError('always'); }, { retries: 1 }); } catch (e) { out.push(e instanceof RangeError ? e.message : '?'); }
  const settled = await Promise.allSettled([Promise.resolve(1), Promise.reject(new Error('no'))]);
  out.push(settled.map(s => s.status === 'fulfilled' ? `+${s.value}` : `-${(s.reason as Error).message}`).join());
  return out.join('\n');
}
