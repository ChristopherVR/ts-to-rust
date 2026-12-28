import test from 'node:test';
import { matchesNode } from './support/host.mjs';

test('process.env supports keys, values, entries, in, Object.hasOwn and spread as Node.js does', async t => {
  await matchesNode(t, `
export function run(): string {
  const keys = Object.keys(process.env);
  const values = Object.values(process.env);
  const entries = Object.entries(process.env);
  const copy: Record<string, string | undefined> = { ...process.env, __TSR_EXTRA: 'yes' };
  const hasPath = 'PATH' in process.env || 'Path' in process.env;
  const hasMissing = '__TSR_DEFINITELY_MISSING_VAR__' in process.env;
  const ownMissing = Object.hasOwn(process.env, '__TSR_DEFINITELY_MISSING_VAR__');
  const firstKey = keys[0] ?? '';
  const ownFirst = Object.hasOwn(process.env, firstKey);
  const entryMatch = entries.length === keys.length && values.length === keys.length
    && entries[0]?.[0] === firstKey && entries[0]?.[1] === values[0];
  return [
    keys.length > 0,
    entryMatch,
    hasPath,
    hasMissing,
    ownMissing,
    ownFirst,
    copy['__TSR_EXTRA'],
    copy[firstKey] === process.env[firstKey],
  ].join('|');
}
`);
});

test('node:timers/promises supports AbortSignal in setTimeout, setImmediate and scheduler.wait', async t => {
  await matchesNode(t, `
import { setTimeout as delay, setImmediate as nextImm, scheduler } from 'node:timers/promises';

export async function run(): Promise<string> {
  const out: string[] = [];

  // 1. Non-aborted with signal
  const acOk = new AbortController();
  out.push(await delay(5, 'ok', { signal: acOk.signal }));
  out.push(await nextImm('imm', { signal: acOk.signal }));
  await scheduler.wait(5, { signal: acOk.signal });
  out.push('waited');

  // 2. Pre-aborted with default reason
  const acPre = new AbortController();
  acPre.abort();
  try {
    await delay(50, 'x', { signal: acPre.signal });
    out.push('unexpected');
  } catch (e) {
    if (e instanceof Error) {
      out.push([e.name, (e as NodeJS.ErrnoException).code, e.message, e.cause instanceof Error ? e.cause.name : 'no'].join(':'));
    }
  }

  // 3. Mid-wait abort with custom reason
  const acMid = new AbortController();
  setTimeout(() => acMid.abort('stop'), 10);
  try {
    await scheduler.wait(200, { signal: acMid.signal });
    out.push('unexpected');
  } catch (e) {
    if (e instanceof Error) {
      out.push([e.name, (e as NodeJS.ErrnoException).code, e.message, String(e.cause)].join(':'));
    }
  }

  // 4. Pre-aborted setImmediate
  try {
    await nextImm('y', { signal: acPre.signal });
    out.push('unexpected');
  } catch (e) {
    if (e instanceof Error) {
      out.push([e.name, (e as NodeJS.ErrnoException).code].join(':'));
    }
  }

  return out.join('|');
}
`);
});

test('util.stripVTControlCharacters and os.machine match Node.js', async t => {
  await matchesNode(t, `
import { stripVTControlCharacters } from 'node:util';
import { machine } from 'node:os';

export function run(): string {
  const colored = '\\x1b[31mred\\x1b[0m and \\x1b[1;32mbold green\\x1b[0m';
  const link = '\\x1b]8;;https://example.com\\x07click\\x1b]8;;\\x07';
  const plain = 'plain text 123';
  return [
    stripVTControlCharacters(colored),
    stripVTControlCharacters(link),
    stripVTControlCharacters(plain),
    machine(),
  ].join('|');
}
`);
});
