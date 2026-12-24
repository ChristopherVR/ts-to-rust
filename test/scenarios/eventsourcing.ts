interface Base { readonly id: string; readonly at: Date }
interface Deposited extends Base { type: 'Deposited'; amount: bigint } interface Withdrawn extends Base { type: 'Withdrawn'; amount: bigint } interface Closed extends Base { type: 'Closed'; reason?: string }
type Event = Deposited | Withdrawn | Closed; type NewEvent = Event extends infer E ? E extends Event ? Omit<E, 'id' | 'at'> : never : never;
class Account {
  private balance = 0n; private closed = false; private changes: Event[] = []; private static seq = 0;
  static replay(events: Iterable<Event>): Account { const a = new Account(); for (const e of events) a.apply(e); return a; }
  private apply(e: Event): void { switch (e.type) { case 'Deposited': this.balance += e.amount; break; case 'Withdrawn': this.balance -= e.amount; break; case 'Closed': this.closed = true; break; default: { const never: never = e; throw new Error(String(never)); } } }
  private raise(e: NewEvent): void { const full = { ...e, id: `e${++Account.seq}`, at: new Date(Date.UTC(2024, 0, Account.seq)) } as Event; this.changes.push(full); this.apply(full); }
  deposit(n: bigint): void { if (this.closed) throw new Error('closed'); this.raise({ type: 'Deposited', amount: n }); }
  withdraw(n: bigint): void { if (n > this.balance) throw new Error(`insufficient: ${this.balance} < ${n}`); this.raise({ type: 'Withdrawn', amount: n }); }
  close(reason?: string): void { this.raise(reason === undefined ? { type: 'Closed' } : { type: 'Closed', reason }); }
  get events(): readonly Event[] { return this.changes; } get total(): string { return this.balance.toLocaleString('en-US'); }
}
export function main(): string {
  const a = new Account(); a.deposit(1000000n); a.withdraw(1n); const out: string[] = []; try { a.withdraw(10n ** 9n); } catch (e) { out.push((e as Error).message); } a.close('done'); try { a.deposit(1n); } catch (e) { out.push((e as Error).message); }
  out.push(a.total, Account.replay(a.events).total, ...a.events.map(e => JSON.stringify(e, (_, v) => typeof v === 'bigint' ? `${v}n` : v))); return out.join('\n');
}
