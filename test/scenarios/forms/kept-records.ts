class Reg { private m = new Map<string, unknown>(); set(k: string, v: unknown): void { this.m.set(k, v); } get<T>(k: string): T { return this.m.get(k) as T; } }
interface Cfg { port: number; host?: string }
export function a(): string { const r = new Reg(); const c: Cfg = { port: 1 }; r.set('c', c); return String(r.get<Cfg>('c').port) + (r.get<Cfg>('c') === c); }
