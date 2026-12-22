import { test } from 'node:test';
import { compareStrings, rejects } from './support/compare.mjs';
import { matchesNode } from './support/host.mjs';

// `const name: Type = async (...) => ...`: a module function with the signature of its annotation.
test('module arrows typed by their annotation match Node', t => matchesNode(t, `
interface Context { path: string; log: string[]; status: number }
type Next = () => Promise<void>;
type Middleware = (ctx: Context, next: Next) => Promise<void>;
type Format = (value: number, unit: string) => string;
const format: Format = (value, unit) => String(value) + unit;
const short: Format = value => String(value);
const loose: () => unknown = () => 5;
const count: (items: number[]) => void = items => { console.log(items.length); };
const handler: Middleware = async ctx => { ctx.status = 200; };
const logger: Middleware = async (ctx, next) => {
  ctx.log.push('> ' + ctx.path);
  await next();
  ctx.log.push('< ' + ctx.status);
};
function compose(stack: Middleware[]): (ctx: Context) => Promise<void> {
  return async ctx => {
    const dispatch = async (i: number): Promise<void> => {
      const layer = stack[i];
      if (layer) await layer(ctx, () => dispatch(i + 1));
    };
    await dispatch(0);
  };
}
function apply(f: Format): string { return f(2, 'ms'); }
export async function run(): Promise<string> {
  const app = compose([logger, handler]);
  const ctx: Context = { path: '/a', log: [], status: 0 };
  await app(ctx);
  count([1, 2]);
  return [format(1, 's'), short(3, 'x'), apply(short), apply(format), String(loose()), ctx.log.join(), String(ctx.status)].join(' ');
}
`));

// A callback stored for later captures a collection parameter its caller changes afterwards.
test('callbacks share the parameters they capture', t => compareStrings(t, `
const later: (() => void)[] = [];
function watch(items: string[], out: string[]): void {
  Promise.resolve().then(() => { out.push(items.join('+')); });
}
export async function run(): Promise<string> {
  const items = ['a'];
  const out: string[] = [];
  watch(items, out);
  items.push('b');
  await null;
  await null;
  return out.join() + later.length;
}
`, ['run'], {}, true));

test('arrows whose annotation gives another signature still fail', t => rejects(t, [
  ['a rest parameter', `const sum: (...values: number[]) => number = (...values) => values.length;
export function run(): number { return sum(1, 2); }`, /annotate the arrow parameters and return type directly/u],
  ['two signatures', `interface F { (value: string): string; (value: number): string }
const show: F = (value: string | number) => String(value);
export function run(): string { return show(1); }`, /annotate the arrow parameters and return type directly/u],
]));
