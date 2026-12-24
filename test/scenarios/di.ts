type Factory<T> = (c: Container) => T;
class Token<T> { constructor(readonly name: string) {} declare readonly _type?: T; }
class Container {
  private factories = new Map<Token<unknown>, Factory<unknown>>();
  private singletons = new Map<Token<unknown>, unknown>();
  bind<T>(token: Token<T>, factory: Factory<T>): this { this.factories.set(token, factory); return this; }
  get<T>(token: Token<T>): T {
    if (this.singletons.has(token)) return this.singletons.get(token) as T;
    const f = this.factories.get(token);
    if (!f) throw new Error(`No provider for ${token.name}`);
    const v = f(this) as T; this.singletons.set(token, v); return v;
  }
}
interface Clock { now(): number }
interface Logger { log(m: string): void; lines: string[] }
class MemLogger implements Logger { lines: string[] = []; constructor(private clock: Clock) {} log(m: string): void { this.lines.push(`[${this.clock.now()}] ${m}`); } }
class UserService { constructor(private logger: Logger) {} create(name: string): { name: string } { this.logger.log(`create ${name}`); return { name }; } }
const CLOCK = new Token<Clock>('Clock'); const LOGGER = new Token<Logger>('Logger'); const USERS = new Token<UserService>('Users');
export function main(): string {
  let t = 0;
  const c = new Container().bind(CLOCK, () => ({ now: () => ++t })).bind(LOGGER, c => new MemLogger(c.get(CLOCK))).bind(USERS, c => new UserService(c.get(LOGGER)));
  const a = c.get(USERS), b = c.get(USERS);
  a.create('ann'); b.create('bob');
  let err = ''; try { c.get(new Token<number>('Missing')); } catch (e) { err = (e as Error).message; }
  return [a === b, c.get(LOGGER).lines.join(','), err].join('\n');
}
