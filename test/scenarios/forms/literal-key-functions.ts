interface Cfg<St extends string> { initial: St; states: Record<St, { next?: St }> }
function run<St extends string>(c: Cfg<St>): string { const n = c.states[c.initial].next; return n ?? '-'; }
export function main(): string { return run<'a' | 'b'>({ initial: 'a', states: { a: { next: 'b' }, b: {} } }); }
