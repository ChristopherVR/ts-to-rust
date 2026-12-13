// Function values held in record fields as upstream's OneDrive client takes them: an optional
// callback called after a check, a callback returning a value or a promise of it (always
// awaited), and a function type whose overloads lower alike, compared with Node.js.
import { test } from 'node:test';
import { compareAwaited } from './support/compare.mjs';

test('optional function fields, value-or-promise results and alike overloads match Node', async t => {
  await compareAwaited(t, `
interface Options {
  canWrite?: (name: string) => boolean | Promise<boolean>;
  label?: ((name: string) => string) | undefined;
}

async function access(options: Options, name: string): Promise<string> {
  if (options.canWrite) return (await options.canWrite(name)) ? 'write' : 'read';
  return 'none';
}

export async function results(): Promise<string> {
  const order: string[] = [];
  const later = Promise.resolve().then(() => { order.push('job'); });
  const direct = await access({ canWrite: name => name === 'a' }, 'a');
  order.push('direct');
  const promised = await access({ canWrite: name => Promise.resolve(name === 'a') }, 'b');
  order.push('promised');
  await later;
  const none = await access({}, 'c');
  return [direct, promised, none, order.join(',')].join(' ');
}

export function narrowed(): string {
  const options: Options = { label: name => '[' + name + ']' };
  const out: string[] = [];
  if (options.label) out.push(options.label('x'));
  const clear = (): void => { options.label = undefined; };
  try {
    if (options.label) {
      clear();
      out.push(options.label('y'));
    }
  } catch (error) {
    out.push(String(error));
  }
  return out.join(' ');
}

interface Measure {
  (text: string): number;
  (text: 'fixed'): number;
}
interface Ruler { measure: Measure }

export function overloads(): string {
  const ruler: Ruler = { measure: (text: string) => text.length };
  return String(ruler.measure('four')) + ' ' + String(ruler.measure('fixed'));
}
`, ['results', 'narrowed', 'overloads']);
});

// As upstream's storage merger: a dictionary of handlers returning a value or a promise of it,
// routed by `F['kind']` and raced against cancellation; an exported generic whose type
// parameters have defaults is exported at them.
test('generic handler dictionaries, F[key] and defaulted generic exports match Node', async t => {
  await compareAwaited(t, `
interface Item { name: string; kind: string }
interface Input<F extends Item = Item> { file: F; kind: F['kind'] }
type Handler<F extends Item = Item> = (input: Input<F>) => string | Promise<string>;

function route<F extends Item = Item>(handlers: Readonly<Record<string, Handler<F> | undefined>>): Map<string, Handler<F> | undefined> {
  return new Map(Object.entries(handlers));
}

async function settle(handler: Handler, input: Input): Promise<string> {
  return await Promise.race([handler(input), new Promise<never>(() => {})]);
}

export async function routed(): Promise<string> {
  const registry = route<Item>({
    docx: input => 'docx:' + input.file.name,
    xlsx: input => Promise.resolve('xlsx:' + input.kind),
    pptx: undefined,
  });
  const out: string[] = [];
  for (const [kind, handler] of registry) {
    out.push(handler ? await settle(handler, { file: { name: 'f.' + kind, kind }, kind }) : kind + ':none');
  }
  return out.join(' ');
}

export function described<F extends Item = Item>(): string {
  const sample: Input<F> | undefined = undefined;
  return sample === undefined ? 'no input' : 'input';
}
`, ['routed', 'described']);
});
