class Q<T extends Record<string, unknown>, S extends keyof T = keyof T> { private w: string[] = []; private cols: string[] = []; constructor(readonly from: string) {}
  pick<K extends keyof T & string>(...cols: K[]): Q<T, K> { this.cols = cols; return this as unknown as Q<T, K>; }
  where<K extends keyof T & string>(col: K, v: T[K]): this { this.w.push(col + '=' + JSON.stringify(v)); return this; }
  clone(): Q<T, S> { const q = new Q<T, S>(this.from); q.w = [...this.w]; q.cols = [...this.cols]; return q; }
  text(): string { return `${this.from}:${this.cols.join('|')}:${this.w.join('&')}`; } }
type User = { id: number; name: string }; type Post = { id: string; votes: number };
export function main(): string { const u = new Q<User>('u').where('id', 1).pick('name'); const p = new Q<Post>('p').where('id', 'x').where('votes', 3); const c = u.clone().where('name', 'z'); return [u.text(), p.text(), c.text(), String(u === (c as unknown))].join(); }
