type Subscriber = { run: () => void; deps: Set<Set<Subscriber>> };
let active: Subscriber | null = null;
interface Signal<T> { get value(): T; set value(v: T) }
function signal<T>(initial: T): Signal<T> {
  let v = initial; const subs = new Set<Subscriber>();
  return {
    get value() { if (active) { subs.add(active); active.deps.add(subs); } return v; },
    set value(n: T) { if (Object.is(n, v)) return; v = n; for (const s of [...subs]) s.run(); },
  };
}
function effect(fn: () => void): () => void {
  const cleanup = () => { for (const d of sub.deps) d.delete(sub); sub.deps.clear(); };
  const sub: Subscriber = { deps: new Set(), run: () => { cleanup(); const prev = active; active = sub; try { fn(); } finally { active = prev; } } };
  sub.run(); return cleanup;
}
function computed<T>(fn: () => T): { readonly value: T } { const s = signal<T>(undefined as T); effect(() => { s.value = fn(); }); return s; }
export function main(): string {
  const out: string[] = []; const a = signal(1), b = signal(2); const sum = computed(() => a.value + b.value);
  const stop = effect(() => { out.push(`sum=${sum.value}`); });
  a.value = 5; b.value = 2; b.value = 10; stop(); a.value = 0;
  out.push(String(sum.value)); return out.join('\n');
}
