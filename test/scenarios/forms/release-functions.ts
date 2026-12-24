class Sem { private queue: Array<() => void> = []; private active = 0; constructor(private readonly n: number) {}
  async acquire(): Promise<() => void> { if (this.active >= this.n) await new Promise<void>(r => this.queue.push(r)); this.active++; let rel = false; return () => { if (rel) return; rel = true; this.active--; this.queue.shift()?.(); }; }
  async run(fn: () => Promise<string>): Promise<string> { const release = await this.acquire(); try { return await fn(); } finally { release(); } } }
async function adder(n: number): Promise<(x: number) => number> { await null; return x => x + n; }
export async function main(): Promise<string> { const s = new Sem(1); const r = await Promise.all(['a', 'b', 'c'].map(x => s.run(async () => x + x))); const f = await adder(3); return r.join() + f(4) + (await adder(1))(2); }
