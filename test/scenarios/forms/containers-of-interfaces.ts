interface Service { start(): string }
class Db implements Service { constructor(private url: string) {} start(): string { return 'db ' + this.url; } }
class Web implements Service { constructor(private db: Db, private port: number) {} start(): string { return this.db.start() + ' web ' + this.port; } }
class Container { private made = new Map<string, unknown>(); private fs = new Map<string, (c: Container) => unknown>(); register<T>(k: string, f: (c: Container) => T): this { this.fs.set(k, f); return this; } resolve<T>(k: string): T { if (this.made.has(k)) return this.made.get(k) as T; const f = this.fs.get(k); if (!f) throw new Error('no ' + k); const v = f(this); this.made.set(k, v); return v as T; } }
export function a(): string { const c = new Container().register('port', () => 80).register('db', () => new Db('u')).register('web', q => new Web(q.resolve<Db>('db'), q.resolve<number>('port'))); return c.resolve<Web>('web').start() + (c.resolve<Db>('db') === c.resolve<Db>('db')); }
export function b(): string { const c = new Container().register('db', () => new Db('u')); return c.resolve<Service>('db').start(); }
