type E = { k: 'lit'; value: number | string } | { k: 'set'; name: string; value: E } | { k: 'flag'; value: boolean } | { k: 'list'; value: E[] };
function run(e: E): string { switch (e.k) { case 'lit': return typeof e.value === 'string' ? JSON.stringify(e.value) : e.value.toFixed(1); case 'set': return e.name + '=' + run(e.value); case 'flag': return e.value ? 'yes' : 'no'; case 'list': return '[' + e.value.map(run).join() + ']'; } }
const lit = (e: E): number | string => { if (e.k !== 'lit') throw new Error('x'); return e.value; };
export function main(): string { const e: E = { k: 'list', value: [{ k: 'lit', value: 3 }, { k: 'set', name: 'a', value: { k: 'lit', value: 'q' } }, { k: 'flag', value: true }] }; return run(e) + JSON.stringify(e) + lit({ k: 'lit', value: 5 }); }
