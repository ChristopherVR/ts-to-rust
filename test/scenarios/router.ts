type Params = Record<string, string>;
interface Ctx { method: string; path: string; params: Params; query: URLSearchParams; status: number; body: unknown }
type Next = () => Promise<void>;
type Handler = (ctx: Ctx, next: Next) => Promise<void> | void;
interface Route { method: string; re: RegExp; keys: string[]; handlers: Handler[] }
class HttpError extends Error { constructor(public status: number, message: string) { super(message); } }
function compose(handlers: Handler[]): (ctx: Ctx) => Promise<void> {
  return ctx => {
    let index = -1;
    const dispatch = async (i: number): Promise<void> => {
      if (i <= index) throw new Error('next() called multiple times');
      index = i; const h = handlers[i]; if (h) await h(ctx, () => dispatch(i + 1));
    };
    return dispatch(0);
  };
}
class App {
  private routes: Route[] = []; private middleware: Handler[] = [];
  use(h: Handler): this { this.middleware.push(h); return this; }
  get(path: string, ...handlers: Handler[]): this { return this.add('GET', path, handlers); }
  post(path: string, ...handlers: Handler[]): this { return this.add('POST', path, handlers); }
  private add(method: string, path: string, handlers: Handler[]): this {
    const keys: string[] = [];
    const re = new RegExp('^' + path.replace(/:(\w+)/g, (_, k: string) => { keys.push(k); return '([^/]+)'; }) + '/?$');
    this.routes.push({ method, re, keys, handlers }); return this;
  }
  async handle(method: string, url: string): Promise<{ status: number; body: string }> {
    const [path = '/', qs = ''] = url.split('?');
    const ctx: Ctx = { method, path, params: {}, query: new URLSearchParams(qs), status: 404, body: { error: 'not found' } };
    let chain = [...this.middleware];
    for (const r of this.routes) {
      if (r.method !== method) continue; const m = r.re.exec(path); if (!m) continue;
      ctx.params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1]!)])); ctx.status = 200; chain = chain.concat(r.handlers); break;
    }
    try { await compose(chain)(ctx); } catch (e) { ctx.status = e instanceof HttpError ? e.status : 500; ctx.body = { error: (e as Error).message }; }
    return { status: ctx.status, body: JSON.stringify(ctx.body) };
  }
}
export async function main(): Promise<string> {
  const log: string[] = []; const users = new Map([['1', { id: '1', name: 'Ann' }], ['2', { id: '2', name: 'Bob' }]]);
  const app = new App().use(async (ctx, next) => { log.push(`--> ${ctx.method} ${ctx.path}`); await next(); log.push(`<-- ${ctx.status}`); })
    .get('/users', ctx => { const q = ctx.query.get('q')?.toLowerCase() ?? ''; ctx.body = [...users.values()].filter(u => u.name.toLowerCase().includes(q)); })
    .get('/users/:id', ctx => { const u = users.get(ctx.params['id']!); if (!u) throw new HttpError(404, `no user ${ctx.params['id']}`); ctx.body = u; })
    .post('/boom', async () => { throw new Error('kaput'); });
  for (const [m, u] of [['GET', '/users?q=an'], ['GET', '/users/2'], ['GET', '/users/9'], ['POST', '/boom'], ['GET', '/nope']] as const) { const r = await app.handle(m, u); log.push(`${r.status} ${r.body}`); }
  return log.join('\n');
}
