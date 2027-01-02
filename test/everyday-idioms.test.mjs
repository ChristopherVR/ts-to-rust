// Forms that application code uses every day.
import assert from 'node:assert/strict';
import test from 'node:test';
import { script } from './support/script.mjs';

test('a list is made and filled in one statement', t => {
  const rust = script(t, `
    interface Task { title: string; tags: string[] }
    const groups: Record<string, Task[]> = {}; const counts = new Map<string, number>();
    const at = { n: 0 }; const key = (): string => 'k' + at.n++ % 2;
    for (const task of [{ title: 'a', tags: ['x', 'y'] }, { title: 'b', tags: ['x'] }]) for (const tag of task.tags) (groups[tag] ||= []).push(task);
    const odd: Record<string, number[]> = {};
    for (const n of [1, 2, 3]) { (odd[n % 2 ? 'odd' : 'even'] ??= []).push(n, n * 2); if (n > 1) (odd['big'] ||= []).push(n); }
    (odd[key()] ??= []).push(1); (odd[key()] ??= []).push(2);
    console.log(Object.entries(groups).map(([k, v]) => k + ':' + v.map(x => x.title).join('/')), odd, at.n, counts.size);
  `);
  assert.ok(rust);
});

test('members of enums are keys of object literals', t => {
  script(t, `
    enum Level { Low, High } enum Way { Up = 'UP', Down = 'DOWN' } const enum Mode { Fast = 'fast' }
    const names: Record<Level, string> = { [Level.Low]: 'low', [Level.High]: 'high' };
    const steps: { [K in Way]: [number, number] } = { [Way.Up]: [0, -1], [Way.Down]: [0, 1] };
    const costs: Record<Mode, number> = { [Mode.Fast]: 3 };
    function called(level: Level): string { return names[level]; }
    console.log(called(Level.High), steps[Way.Up][1], costs[Mode.Fast], names, Object.keys(steps));
    const byNumber: Record<number, string> = { 5: 'a', 2: 'b' }; console.log(byNumber);
  `);
});

test('a result that is either a value or an error is made by helpers', t => {
  script(t, `
    type Result<T, E = Error> = { ok: true; value: T } | { ok: false; error: E };
    const ok = <T>(value: T): Result<T, never> => ({ ok: true, value });
    const err = <E>(error: E): Result<never, E> => ({ ok: false, error });
    function parse(s: string): Result<number, string> { const n = Number(s); return Number.isNaN(n) ? err(\`bad \${s}\`) : ok(n); }
    function all<T, E>(results: Result<T, E>[]): Result<T[], E> {
      const out: T[] = []; for (const r of results) { if (!r.ok) return r; out.push(r.value); } return ok(out);
    }
    for (const list of [['1', '2'], ['1', 'z']]) { const r = all(list.map(parse)); console.log(r.ok ? r.value.join() : r.error); }
  `);
});

test('files of JSON are read, changed and written with their type', t => {
  script(t, `
    import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
    import { basename, extname, join } from 'node:path'; import { tmpdir } from 'node:os';
    interface Config { name: string; size?: number }
    const dir = mkdtempSync(join(tmpdir(), 'idioms-')); const file = join(dir, 'a.json');
    const save = (c: Config): void => writeFileSync(file, JSON.stringify(c, null, 2));
    const load = (): Config => JSON.parse(readFileSync(file, 'utf8')) as Config;
    save({ name: 'x', size: 1 }); const config = load(); config.size = (config.size ?? 0) + 1; save(config);
    console.log(load(), basename(file, extname(file)), existsSync(file));
    let n = 0; const bump = (): number => { config.size = ++n; return n; };
    console.log(config, bump(), config.size);
    rmSync(dir, { recursive: true }); console.log(existsSync(dir));
  `);
});

test('bigints are constants of a module and follow text in the console', t => {
  script(t, `
    const a = 5n, b = -3n, big = 2n ** 64n, c = -(a + b) * 2n, d = 7n / 2n % 2n, e = 1n << 70n;
    const area = (): bigint => a * b;
    console.log(a + 1n, area(), [a], a > b, big, c, d, e, big.toString(16));
    const word = [...'hello'].sort().join(''); console.log(word, a, { a });
    const show = (text: string): void => console.log(text, a); show('x'); show('%d!'); show('%s!');
  `);
});
