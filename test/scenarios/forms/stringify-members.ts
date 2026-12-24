interface C { body: unknown; status: number }
function mk(c: C): { status: number; body: string } { return { status: c.status, body: JSON.stringify(c.body) }; }
class R { log: string[] = []; put(v: unknown): string { const s: string = JSON.stringify(v); this.log.push(JSON.stringify(v)); return s + JSON.stringify(v).length; } }
async function am(c: C): Promise<{ status: number; body: string }> { await null; return { status: c.status, body: JSON.stringify(c.body) }; }
export async function main(): Promise<string> { const r = new R(); return mk({ status: 1, body: { a: [1, 'x'] } }).body + r.put({ z: 1 }) + r.put([null]) + r.log.join() + (await am({ status: 2, body: 5 })).body; }
