import test from 'node:test';
import { matchesNode } from './support/host.mjs';

const classes = `
class AppError extends Error {
  code = 'E0';
  constructor(message: string, options?: ErrorOptions) { super(message, options); this.name = 'AppError'; }
  tag(): string { return this.code + '!'; }
}
class Deeper extends AppError { level = 2; }
`;

test('a catch binding asserted to an Error subclass reads its members', t => matchesNode(t, `${classes}
export function run(): string {
  const out: string[] = [];
  for (const n of [1, 2, 3]) {
    try {
      if (n === 1) throw new AppError('a', { cause: new Error('why') });
      if (n === 2) throw new Deeper('b', { cause: new Error('inner') });
      throw new AppError('c');
    } catch (e) {
      out.push(String((e as AppError).code), (e as AppError).message, (e as AppError).tag());
      const error = e as AppError;
      out.push(error.code, error.message, error.name, String(error), String(error.cause), String((e as AppError).cause));
      out.push(String(typeof error.stack), String(error instanceof Deeper));
      if (error instanceof Deeper) out.push(String(error.level));
      try { throw error; } catch (again) { out.push(String(again === e)); }
    }
  }
  return out.join();
}
`));

test('the message of a plain Error asserted to a subclass', t => matchesNode(t, `${classes}
export function run(): string {
  try {
    throw new RangeError('plain');
  } catch (e) {
    const error = e as AppError;
    return [error.message, error.name, (e as AppError).message, String(error instanceof AppError), String(error)].join();
  }
}
`));
