interface Components { position: { x: number; y: number }; velocity: { dx: number; dy: number }; health: number; name: string }
type Entity = number;
class World { private next = 1; private stores: { [K in keyof Components]: Map<Entity, Components[K]> } = { position: new Map(), velocity: new Map(), health: new Map(), name: new Map() };
  spawn(c: Partial<Components>): Entity { const id = this.next++; for (const k of Object.keys(c) as (keyof Components)[]) this.set(id, k, c[k]!); return id; }
  set<K extends keyof Components>(e: Entity, k: K, v: Components[K]): void { this.stores[k].set(e, v); }
  get<K extends keyof Components>(e: Entity, k: K): Components[K] | undefined { return this.stores[k].get(e); }
  *query(...ks: (keyof Components)[]): Generator<Entity> { const [first, ...rest] = ks; if (!first) return; for (const e of this.stores[first].keys()) if (rest.every(k => this.stores[k].has(e))) yield e; } }
export function main(): string { const w = new World(); w.spawn({ position: { x: 0, y: 0 }, velocity: { dx: 1, dy: 2 }, name: 'mover' }); w.spawn({ position: { x: 5, y: 5 }, name: 'rock', health: 3 }); for (let i = 0; i < 3; i++) for (const e of w.query('position', 'velocity')) { const p = w.get(e, 'position')!, v = w.get(e, 'velocity')!; p.x += v.dx; p.y += v.dy; } return [...w.query('name', 'position')].map(e => `${w.get(e, 'name')} ${JSON.stringify(w.get(e, 'position'))} ${w.get(e, 'health') ?? '-'}`).join('\n'); }
