import { test } from 'node:test';
import { matchesNode } from './support/host.mjs';

test('Error { cause } and AggregateError match Node.js', async t => {
  await matchesNode(t, `
export function errorCauses(): string {
  const root = new TypeError('root-fail');
  const mid = new Error('mid-fail', { cause: root });
  const top = new RangeError('top-fail', { cause: mid });
  const plain = new Error('no-cause');
  const prim = new SyntaxError('prim-cause', { cause: 42 });

  let caught = '';
  try {
    throw top;
  } catch (e) {
    if (e instanceof RangeError) {
      const c1 = e.cause;
      const c2 = c1 instanceof Error ? c1.cause : undefined;
      caught = [
        e.name,
        e.message,
        String(c1 instanceof Error),
        c1 instanceof Error ? c1.message : '',
        String(c2 instanceof TypeError),
        c2 instanceof Error ? c2.message : '',
      ].join(',');
    }
  }

  return [
    caught,
    typeof plain.cause,
    String(plain.cause),
    typeof prim.cause,
    String(prim.cause),
  ].join('|');
}

export function aggregateErrors(): string {
  const e1 = new TypeError('first');
  const e2 = new RangeError('second');
  const agg = new AggregateError([e1, e2, 'third'], 'multiple failures', { cause: 'batch' });

  let info = '';
  try {
    throw agg;
  } catch (e) {
    const isAgg = e instanceof AggregateError;
    const isErr = e instanceof Error;
    if (e instanceof AggregateError) {
      const list = e.errors;
      const parts: string[] = [];
      for (const item of list) {
        parts.push(String(item));
      }
      info = [
        String(isAgg),
        String(isErr),
        e.name,
        e.message,
        String(list.length),
        parts.join(';'),
        String(e.cause),
      ].join(',');
    }
  }
  return info;
}

export async function asyncCause(): Promise<string> {
  try {
    await Promise.reject(new Error('async-boom', { cause: new URIError('bad-uri') }));
    return 'none';
  } catch (e) {
    if (e instanceof Error && e.cause instanceof URIError) {
      return e.message + '->' + e.cause.name + ':' + e.cause.message;
    }
    return 'other';
  }
}
`);
});
