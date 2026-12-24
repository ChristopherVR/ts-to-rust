type S = 'idle' | 'loading' | 'success' | 'failure'; type E = 'FETCH' | 'RESOLVE' | 'REJECT' | 'RETRY';
interface MachineConfig<St extends string, Ev extends string, C> { initial: St; context: C; states: Record<St, { on?: Partial<Record<Ev, { target: St; action?: (ctx: C) => C; guard?: (ctx: C) => boolean }>>; entry?: (ctx: C) => void }> }
class Machine<St extends string, Ev extends string, C> {
  state: St; context: C; history: St[] = [];
  constructor(private config: MachineConfig<St, Ev, C>) { this.state = config.initial; this.context = config.context; }
  send(ev: Ev): boolean { const t = this.config.states[this.state].on?.[ev]; if (!t || (t.guard && !t.guard(this.context))) return false; this.history.push(this.state); if (t.action) this.context = t.action(this.context); this.state = t.target; this.config.states[this.state].entry?.(this.context); return true; }
}
export function main(): string {
  const log: string[] = [];
  const m = new Machine<S, E, { retries: number }>({ initial: 'idle', context: { retries: 0 }, states: {
    idle: { on: { FETCH: { target: 'loading' } } },
    loading: { on: { RESOLVE: { target: 'success' }, REJECT: { target: 'failure', action: c => ({ ...c, retries: c.retries + 1 }) } }, entry: c => { log.push(`loading #${c.retries}`); } },
    success: {}, failure: { on: { RETRY: { target: 'loading', guard: c => c.retries < 2 } } } } });
  for (const e of ['RESOLVE', 'FETCH', 'REJECT', 'RETRY', 'REJECT', 'RETRY'] as E[]) log.push(`${e}:${m.send(e)}:${m.state}`);
  return log.concat(m.history.join('>'), JSON.stringify(m.context)).join('\n');
}
