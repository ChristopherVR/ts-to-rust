interface Cfg<St extends string> { initial: St; states: Record<St, { next?: St }> }
class M<St extends string> { state: St; constructor(private config: Cfg<St>) { this.state = config.initial; } step(): void { const n = this.config.states[this.state].next; if (n) this.state = n; } }
export function main(): string { const m = new M<'a' | 'b'>({ initial: 'a', states: { a: { next: 'b' }, b: {} } }); m.step(); m.step(); return m.state; }
